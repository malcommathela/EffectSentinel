import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli.js");
const fixtures = join(root, "test", "fixtures", "scenarios");

async function runAll(name) {
  const dir = join(fixtures, name);
  const { parseContract } = await import(pathToFileURL(join(root, "dist", "contract.js")));
  const { runScenarios } = await import(pathToFileURL(join(root, "dist", "scenarios.js")));
  const contract = parseContract(readFileSync(join(dir, "effect-sentinel.yaml"), "utf8"), dir, "effect-sentinel.yaml");
  return runScenarios(contract, dir);
}

function runCli(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: root });
}

test("safe fixture passes duplicate-delivery and commit-then-timeout scenarios", async () => {
  const results = await runAll("safe");
  assert.deepEqual(results.map((r) => [r.scenario, r.status]), [
    ["duplicate_delivery", "passed"],
    ["provider_commit_then_timeout", "passed"],
  ]);
  const duplicateTrace = results[0].trace.map((e) => e.type);
  assert.ok(duplicateTrace.includes("provider.capture.commit"));
  assert.ok(duplicateTrace.includes("provider.capture.deduplicated"));
  const timeoutTrace = results[1].trace.map((e) => e.type);
  assert.ok(timeoutTrace.includes("provider.capture.timeout_after_commit"));
  assert.ok(timeoutTrace.includes("provider.capture.deduplicated"));
  for (const result of results) {
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].location, undefined);
    assert.equal(result.findings[0].status, "passed");
  }
});

test("vulnerable fixture is detected in both scenarios with distinct keys", async () => {
  const results = await runAll("vulnerable");
  assert.deepEqual(results.map((r) => [r.scenario, r.status, r.findings[0].ruleId]), [
    ["duplicate_delivery", "detected", "SC001"],
    ["provider_commit_then_timeout", "detected", "SC002"],
  ]);
  for (const result of results) {
    assert.equal(result.findings[0].severity, "error");
    assert.match(result.findings[0].evidence.join("\n"), /provider committed 2 effect\(s\)/);
    assert.equal(result.findings[0].location, undefined);
  }
});

test("missing instrumentation and unimplemented scenarios are unverified, never passed", async () => {
  const results = await runAll("no-instrumentation");
  assert.deepEqual(results.map((r) => [r.scenario, r.status]), [
    ["duplicate_delivery", "unverified"],
    ["concurrent_duplicate", "unverified"],
  ]);
});

test("scenario traces are deterministic across repeated runs", async () => {
  assert.deepEqual(await runAll("safe"), await runAll("safe"));
  assert.deepEqual(await runAll("vulnerable"), await runAll("vulnerable"));
});

test("check integrates scenarios: safe fixture exits 0 with scenario traces in JSON", () => {
  const result = runCli(
    "check",
    "--contract",
    join(fixtures, "safe", "effect-sentinel.yaml"),
    "--format",
    "json",
  );
  assert.equal(result.status, 0);
  const report = JSON.parse(result.stdout);
  assert.equal(report.summary.detected, 0);
  assert.equal(report.scenarios.length, 2);
  assert.deepEqual(report.scenarios.map((s) => s.status), ["passed", "passed"]);
  assert.ok(report.scenarios[0].trace.length > 0);
});

test("check integrates scenarios: vulnerable fixture exits 1 with SC001/SC002 and no SARIF locations for them", () => {
  const contract = join(fixtures, "vulnerable", "effect-sentinel.yaml");
  const json = runCli("check", "--contract", contract, "--format", "json");
  assert.equal(json.status, 1);
  const report = JSON.parse(json.stdout);
  const ruleIds = report.findings.map((f) => f.ruleId);
  assert.ok(ruleIds.includes("SC001"));
  assert.ok(ruleIds.includes("SC002"));

  const sarifResult = runCli("check", "--contract", contract, "--format", "sarif");
  assert.equal(sarifResult.status, 1);
  const sarif = JSON.parse(sarifResult.stdout);
  const scenarioResults = sarif.runs[0].results.filter((r) => r.ruleId.startsWith("SC"));
  assert.equal(scenarioResults.length, 2);
  for (const r of scenarioResults) {
    assert.equal(r.locations, undefined);
  }
});

test("check JSON with scenarios is byte-identical across repeated runs", () => {
  const args = ["check", "--contract", join(fixtures, "safe", "effect-sentinel.yaml"), "--format", "json"];
  const a = runCli(...args);
  const b = runCli(...args);
  assert.equal(a.status, 0);
  assert.equal(a.stdout, b.stdout);
});

test("validate never executes scenario handlers", () => {
  const result = runCli("validate", join(fixtures, "safe", "effect-sentinel.yaml"));
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^valid:/);
});
