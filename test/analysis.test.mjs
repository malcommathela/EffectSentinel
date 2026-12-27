import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = join(root, "test", "fixtures", "analysis");

async function load(name) {
  const dir = join(fixtures, name);
  const { parseContract } = await import(pathToFileURL(join(root, "dist", "contract.js")));
  const analysis = await import(pathToFileURL(join(root, "dist", "analysis.js")));
  const contract = parseContract(readFileSync(join(dir, "effect-sentinel.yaml"), "utf8"), dir, "effect-sentinel.yaml");
  return { dir, contract, analysis };
}

test("program resolves handler export and symbol without executing target code", async () => {
  const { dir, contract, analysis } = await load("valid");
  const context = analysis.createAnalysis(contract, dir);
  const handler = context.handlers.get("capture-order-payment");
  assert.equal(handler.problems.length, 0);
  assert.equal(handler.exportName, "handler");
  const declText = handler.declaration.getText();
  assert.match(declText, /export function handler/);
  assert.equal(handler.callable.parameters.length, 1);
  assert.equal(handler.callable.parameters[0].name.getText(), "event");
  const location = analysis.locationOf(context, handler.file, handler.declaration);
  assert.deepEqual(location, { file: "src/handlers/capture.ts", line: 3, column: 1 });
  assert.ok(context.program.getSourceFiles().length > 0);
});

test("analysis is deterministic across repeated runs", async () => {
  const { dir, contract, analysis } = await load("valid");
  const first = analysis.analyzeContract(contract, dir);
  const second = analysis.analyzeContract(contract, dir);
  assert.deepEqual(first, second);
});

for (const [name, pattern] of [
  ["missing-export", /handler export "handler" was not found/],
  ["unsupported-shape", /is not a supported function shape/],
]) {
  test(`${name} is reported unverified, not passed`, async () => {
    const { dir, contract, analysis } = await load(name);
    const findings = analysis.analyzeContract(contract, dir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "ES000");
    assert.equal(findings[0].status, "unverified");
    assert.equal(findings[0].severity, "warning");
    assert.match(findings[0].message, pattern);
    assert.ok(findings[0].id);
  });
}

test("unsupported-shape finding carries the declaration location", async () => {
  const { dir, contract, analysis } = await load("unsupported-shape");
  const [finding] = analysis.analyzeContract(contract, dir);
  assert.deepEqual(finding.location, { file: "src/handlers/capture.ts", line: 1, column: 14 });
});

test("malformed tsconfig fails analysis instead of passing", async () => {
  const { dir, contract, analysis } = await load("malformed-tsconfig");
  assert.throws(
    () => analysis.createAnalysis(contract, dir),
    (error) => error.name === "AnalysisError" && error.diagnostics.length > 0,
  );
});

test("sortFindings is deterministic regardless of input order", async () => {
  const { createFinding, sortFindings } = await import(pathToFileURL(join(root, "dist", "findings.js")));
  const mk = (line, ruleId, message) =>
    createFinding({
      ruleId,
      severity: "error",
      status: "detected",
      confidence: "high",
      title: "t",
      message,
      workflow: "w",
      location: { file: "src/h.ts", line, column: 1 },
      evidence: [],
    });
  const a = mk(2, "ES001", "b");
  const b = mk(1, "ES001", "a");
  const c = mk(1, "ES000", "z");
  assert.deepEqual(sortFindings([a, b, c]).map((f) => f.id), [c.id, b.id, a.id]);
  assert.deepEqual(sortFindings([c, a, b]).map((f) => f.id), [c.id, b.id, a.id]);
  assert.equal(a.id, mk(2, "ES001", "b").id);
});
