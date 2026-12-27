import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli.js");
const es001 = join(root, "test", "fixtures", "es001");

function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: root });
}

function check(name, format) {
  return run("check", "--contract", join(es001, name, "effect-sentinel.yaml"), "--format", format);
}

test("text, JSON and SARIF serializers are deterministic, located and redacted", async () => {
  const reporting = await import(pathToFileURL(join(root, "dist", "reporting.js")));
  const { createFinding } = await import(pathToFileURL(join(root, "dist", "findings.js")));
  const findings = [
    createFinding({
      ruleId: "ES001",
      severity: "error",
      status: "detected",
      confidence: "high",
      title: "t",
      message: "secret=hunter2 token: abc123 Bearer xyz789",
      workflow: "w",
      location: { file: "src/h.ts", line: 3, column: 7 },
      evidence: ["password: hunter2"],
      remediation: "api_key=zzz",
    }),
    createFinding({
      ruleId: "ES001",
      severity: "info",
      status: "passed",
      confidence: "high",
      title: "t",
      message: "ok",
      workflow: "w",
      evidence: [],
    }),
  ];
  const report = reporting.buildReport([findings[1], findings[0]], "effect-sentinel.yaml", 1, "0.1.0");
  assert.deepEqual(report.summary, { detected: 1, unverified: 0, passed: 1, total: 2 });
  assert.equal(report.findings[0].location.line, 3);

  const text = reporting.toTextReport(report);
  assert.match(text, /src\/h\.ts:3:7: error ES001 \[detected\]/);
  assert.match(text, /evidence: password: \[REDACTED\]/);
  assert.doesNotMatch(text, /hunter2|abc123|xyz789|zzz/);

  const json = JSON.parse(reporting.toJsonReport(report));
  assert.equal(json.schemaVersion, 1);
  assert.equal(json.tool.name, "EffectSentinel");
  assert.equal(json.findings[0].location.line, 3);
  assert.doesNotMatch(JSON.stringify(json), /hunter2|abc123|xyz789/);

  const sarif = JSON.parse(reporting.toSarifReport(report));
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].tool.driver.name, "EffectSentinel");
  assert.equal(sarif.runs[0].tool.driver.rules[0].id, "ES001");
  assert.equal(sarif.runs[0].results.length, 1);
  const region = sarif.runs[0].results[0].locations[0].physicalLocation.region;
  assert.deepEqual(region, { startLine: 3, startColumn: 7 });
  assert.equal(sarif.runs[0].results[0].level, "error");
  assert.doesNotMatch(JSON.stringify(sarif), /hunter2|abc123|xyz789/);

  const again = reporting.buildReport(findings, "effect-sentinel.yaml", 1, "0.1.0");
  assert.equal(reporting.toJsonReport(again), reporting.toJsonReport(report));
  assert.equal(reporting.toSarifReport(again), reporting.toSarifReport(report));
  assert.equal(reporting.toTextReport(again), text);
});

test("check on a safe fixture passes with exit 0 and JSON summary", () => {
  const result = check("safe-body", "json");
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.summary.detected, 0);
  assert.equal(report.summary.passed, 1);
  assert.equal(report.findings[0].status, "passed");
  assert.equal(report.findings[0].location.file, "src/handlers/capture.ts");
});

test("check on a vulnerable fixture blocks with exit 1 in text and SARIF", () => {
  const contract = join(es001, "vulnerable-direct", "effect-sentinel.yaml");
  const text = run("check", "--contract", contract);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /error ES001 \[detected\]/);
  assert.match(text.stdout, /evidence:/);
  assert.match(text.stdout, /remediation:/);

  const sarif = JSON.parse(run("check", "--contract", contract, "--format", "sarif").stdout);
  assert.equal(sarif.runs[0].results[0].ruleId, "ES001");
  assert.equal(
    sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri,
    "src/handlers/capture.ts",
  );
});

test("check JSON output is byte-identical across repeated runs", () => {
  const a = check("vulnerable-direct", "json");
  const b = check("vulnerable-direct", "json");
  assert.equal(a.status, 1);
  assert.equal(a.stdout, b.stdout);
});

test("check on an unverified fixture does not fail by default", () => {
  const result = check("unsupported-wrapper", "json");
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.summary.unverified, 1);
  assert.equal(report.summary.detected, 0);
});

test("check with an invalid contract exits 2 without a report", () => {
  const result = run("check", "--contract", join(root, "test", "fixtures", "invalid", "unknown-fields.yaml"));
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /unknown field/);
});

test("check with an analysis error exits 2 without a pass", () => {
  const result = run(
    "check",
    "--contract",
    join(root, "test", "fixtures", "analysis", "malformed-tsconfig", "effect-sentinel.yaml"),
    "--format",
    "json",
  );
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.length > 0);
});

test("check with a missing contract exits 2", () => {
  const result = run("check", "--contract", "nope.yaml");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read contract file/);
});

for (const args of [
  ["check", "--format", "yaml"],
  ["check", "--contract"],
  ["check", "--format"],
  ["check", "--contract", "a.yaml", "--contract", "b.yaml"],
  ["check", "positional"],
]) {
  test(`check usage error ${JSON.stringify(args)} exits 2`, () => {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: effect-sentinel/);
  });
}
