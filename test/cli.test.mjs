import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli.js");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

function run(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

test("--help exits 0 and prints usage", () => {
  const result = run("--help");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: effect-sentinel/);
  assert.match(result.stdout, /--version/);
  assert.match(result.stdout, /validate \[contract\]/);
  assert.equal(result.stderr, "");
});

test("--version exits 0 and prints the package version", () => {
  const result = run("--version");
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), pkg.version);
  assert.equal(result.stderr, "");
});

for (const args of [[], ["--bogus"], ["check", "--bogus"], ["--help", "extra"]]) {
  test(`invalid invocation ${JSON.stringify(args)} exits 2`, () => {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: effect-sentinel/);
    assert.equal(result.stdout, "");
  });
}
