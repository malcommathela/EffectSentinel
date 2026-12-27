import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli.js");
const fixtures = join(root, "test", "fixtures");
const validDir = join(fixtures, "valid", "minimal");
const validContract = join(validDir, "effect-sentinel.yaml");

function run(args, cwd = root) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd });
}

test("validate accepts a valid contract and does not execute its handler", () => {
  const result = run(["validate", validContract]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `valid: ${validContract} (2 workflow(s))\n`);
  assert.equal(result.stderr, "");
});

test("validate defaults to effect-sentinel.yaml in the working directory", () => {
  const result = run(["validate"], validDir);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^valid: effect-sentinel\.yaml/);
});

test("handler paths resolve relative to the contract file, not the cwd", () => {
  const result = run(["validate", validContract], fixtures);
  assert.equal(result.status, 0);
});

test("valid contract parses into a deterministic normalized structure", async () => {
  const { parseContract } = await import(pathToFileURL(join(root, "dist", "contract.js")));
  const source = readFileSync(validContract, "utf8");
  const expected = {
    version: 1,
    source: { tsconfig: "tsconfig.json" },
    workflows: [
      {
        id: "capture-order-payment",
        handler: { file: "src/handlers/capture-payment.ts", exportName: "handler" },
        identity: { operationId: "event.data.paymentOperationId" },
        scenarios: ["duplicate_delivery", "partial_batch_failure"],
      },
      {
        id: "refund-order-payment",
        handler: { file: "src/handlers/capture-payment.ts", exportName: "handler" },
        identity: { operationId: "event.data.refundId" },
        scenarios: [],
      },
    ],
  };
  assert.deepEqual(parseContract(source, validDir, "effect-sentinel.yaml"), expected);
  assert.deepEqual(parseContract(source, validDir, "effect-sentinel.yaml"), expected);
});

const invalidCases = [
  ["malformed.yaml", /malformed\.yaml:\d+:\d+:/],
  ["unsupported-version.yaml", /version: unsupported version 2: expected 1/],
  ["missing-fields.yaml", /workflows\[0\]\.handler: missing required field "handler"/],
  ["missing-fields.yaml", /version: missing required field "version"/],
  ["unknown-fields.yaml", /project: unknown field "project"/],
  ["unknown-fields.yaml", /workflows\[0\]\.guarantees: unknown field "guarantees"/],
  ["unknown-fields.yaml", /workflows\[0\]\.identity\.aggregate_id: unknown field "aggregate_id"/],
  ["duplicate-ids.yaml", /workflows\[1\]\.id: duplicate workflow id "capture-order-payment"/],
  ["unresolved-handler.yaml", /workflows\[0\]\.handler: handler file not found/],
  ["invalid-identity.yaml", /workflows\[0\]\.identity\.operation_id: invalid identity property path/],
  ["unsupported-scenario.yaml", /workflows\[0\]\.scenarios\[0\]: unsupported scenario "explode_everything"/],
  ["unsupported-scenario.yaml", /workflows\[0\]\.scenarios\[2\]: duplicate scenario "duplicate_delivery"/],
];

for (const [file, pattern] of invalidCases) {
  test(`validate rejects ${file} (${pattern})`, () => {
    const result = run(["validate", join(fixtures, "invalid", file)]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, pattern);
    assert.equal(result.stdout, "");
  });
}

test("validate reports a missing contract file with exit 2", () => {
  const result = run(["validate", "does-not-exist.yaml"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /cannot read contract file \(ENOENT\)/);
});

test("validate with extra arguments is a usage error", () => {
  const result = run(["validate", validContract, "extra"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: effect-sentinel/);
});
