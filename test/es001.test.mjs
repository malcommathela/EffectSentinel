import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "test", "fixtures", "es001");

async function analyze(name) {
  const dir = join(fixtures, name);
  const { parseContract } = await import(pathToFileURL(join(root, "dist", "contract.js")));
  const { analyzeContract } = await import(pathToFileURL(join(root, "dist", "analysis.js")));
  const { ES001_RULES } = await import(pathToFileURL(join(root, "dist", "es001.js")));
  const contract = parseContract(readFileSync(join(dir, "effect-sentinel.yaml"), "utf8"), dir, "effect-sentinel.yaml");
  return analyzeContract(contract, dir, ES001_RULES);
}

function lineOf(name, needle) {
  const lines = readFileSync(join(fixtures, name, "src", "handlers", "capture.ts"), "utf8").split("\n");
  const index = lines.findIndex((line) => line.includes(needle));
  assert.ok(index >= 0, `fixture ${name} missing ${needle}`);
  return index + 1;
}

const cases = [
  ["vulnerable-direct", "detected", "record.messageId"],
  ["vulnerable-json", "detected", "record.messageId"],
  ["vulnerable-destructured", "detected", "{ messageId }"],
  ["safe-body", "passed", "body.data.paymentOperationId"],
  ["safe-direct", "passed", "event.data.paymentOperationId"],
  ["safe-foreach", "passed", "body.data.paymentOperationId"],
  ["near-miss-logging", "passed", "body.data.paymentOperationId"],
  ["near-miss-body-field", "passed", "body.data.messageId"],
  ["unsupported-wrapper", "unverified", "getOperationId(record)"],
  ["unsupported-computed", "unverified", "record[field]"],
];

for (const [name, status, needle] of cases) {
  test(`ES001 ${name} -> ${status}`, async () => {
    const findings = await analyze(name);
    assert.equal(findings.length, 1);
    const [finding] = findings;
    assert.equal(finding.ruleId, "ES001");
    assert.equal(finding.status, status);
    assert.equal(finding.workflow, "capture-order-payment");
    assert.ok(finding.evidence.length >= 2);
    assert.ok(finding.id);
    if (status === "detected") {
      assert.equal(finding.severity, "error");
      assert.equal(finding.confidence, "high");
      assert.deepEqual(finding.location, {
        file: "src/handlers/capture.ts",
        line: lineOf(name, needle),
        column: finding.location.column,
      });
      assert.match(finding.message, /delivery-specific field "messageId"/);
      assert.match(finding.message, /declared stable path "event\.data\.paymentOperationId"/);
    } else if (status === "passed") {
      assert.equal(finding.severity, "info");
      assert.equal(finding.location.line, lineOf(name, needle));
    } else {
      assert.equal(finding.severity, "warning");
      assert.equal(finding.location.line, lineOf(name, needle));
    }
  });
}

test("ES001 findings are deterministic across repeated runs", async () => {
  assert.deepEqual(await analyze("vulnerable-direct"), await analyze("vulnerable-direct"));
});
