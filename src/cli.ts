#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ContractError, parseContract } from "./contract.js";

const VERSION = "0.1.0";

const HELP = `Usage: effect-sentinel [options]
       effect-sentinel validate [contract]

Options:
  --help     Show this help message
  --version  Show version

Commands:
  validate [contract]  Validate a contract file (default: effect-sentinel.yaml)

Exit codes:
  0  Successful invocation
  2  Invalid contract or unsupported invocation
`;

const args = process.argv.slice(2);

function unsupported(): void {
  const detail = args.length > 0 ? ` ${args.join(" ")}` : "";
  process.stderr.write(`error: unsupported invocation${detail}\n\n${HELP}`);
  process.exitCode = 2;
}

if (args.length === 1 && args[0] === "--help") {
  process.stdout.write(HELP);
} else if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
} else if (args[0] === "validate" && args.length <= 2) {
  const contractArg = args[1] ?? "effect-sentinel.yaml";
  const contractPath = resolve(contractArg);
  let source: string | undefined;
  try {
    source = readFileSync(contractPath, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "read error";
    process.stderr.write(`${contractArg}: cannot read contract file (${code})\n`);
    process.exitCode = 2;
  }
  if (source !== undefined) {
    try {
      const contract = parseContract(source, dirname(contractPath), contractArg);
      process.stdout.write(`valid: ${contractArg} (${contract.workflows.length} workflow(s))\n`);
    } catch (error) {
      if (error instanceof ContractError) {
        process.stderr.write(`${error.diagnostics.join("\n")}\n`);
      } else {
        process.stderr.write(`${contractArg}: ${error instanceof Error ? error.message : String(error)}\n`);
      }
      process.exitCode = 2;
    }
  }
} else {
  unsupported();
}
