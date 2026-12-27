#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { AnalysisError, analyzeContract } from "./analysis.js";
import { ContractError, parseContract, type Contract } from "./contract.js";
import { ES001_RULES } from "./es001.js";
import { buildReport, serializeReport, type ReportFormat } from "./reporting.js";
import { runScenarios } from "./scenarios.js";

const VERSION = "0.1.0";

const HELP = `Usage: effect-sentinel [options]
       effect-sentinel validate [contract]
       effect-sentinel check [--contract <path>] [--format <text|json|sarif>]

Options:
  --help     Show this help message
  --version  Show version

Commands:
  validate [contract]  Validate a contract file (default: effect-sentinel.yaml)
  check                Run static analysis and report findings

Exit codes:
  0  Valid contract with no blocking findings
  1  One or more blocking findings
  2  Invalid contract, unsupported invocation, or analysis error
`;

const args = process.argv.slice(2);

function unsupported(): void {
  const detail = args.length > 0 ? ` ${args.join(" ")}` : "";
  process.stderr.write(`error: unsupported invocation${detail}\n\n${HELP}`);
  process.exitCode = 2;
}

function loadContract(contractArg: string): Contract | undefined {
  const contractPath = resolve(contractArg);
  let source: string;
  try {
    source = readFileSync(contractPath, "utf8");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "read error";
    process.stderr.write(`${contractArg}: cannot read contract file (${code})\n`);
    process.exitCode = 2;
    return undefined;
  }
  try {
    return parseContract(source, dirname(contractPath), contractArg);
  } catch (error) {
    if (error instanceof ContractError) {
      process.stderr.write(`${error.diagnostics.join("\n")}\n`);
    } else {
      process.stderr.write(`${contractArg}: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    process.exitCode = 2;
    return undefined;
  }
}

if (args.length === 1 && args[0] === "--help") {
  process.stdout.write(HELP);
} else if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
} else if (args[0] === "validate" && args.length <= 2) {
  const contractArg = args[1] ?? "effect-sentinel.yaml";
  const contract = loadContract(contractArg);
  if (contract) {
    process.stdout.write(`valid: ${contractArg} (${contract.workflows.length} workflow(s))\n`);
  }
} else if (args[0] === "check") {
  let contractArg = "effect-sentinel.yaml";
  let format: ReportFormat = "text";
  let seenContract = false;
  let seenFormat = false;
  let valid = true;
  for (let i = 1; i < args.length; i++) {
    const flag = args[i];
    const value = args[i + 1];
    if (flag === "--contract" && !seenContract && value !== undefined) {
      contractArg = value;
      seenContract = true;
      i++;
    } else if (flag === "--format" && !seenFormat && value !== undefined) {
      if (value === "text" || value === "json" || value === "sarif") {
        format = value;
        seenFormat = true;
        i++;
      } else {
        valid = false;
        break;
      }
    } else {
      valid = false;
      break;
    }
  }
  if (!valid) {
    unsupported();
  } else {
    const contract = loadContract(contractArg);
    if (contract) {
      try {
        const contractDir = dirname(resolve(contractArg));
        const findings = analyzeContract(contract, contractDir, ES001_RULES);
        const scenarioResults = await runScenarios(contract, contractDir);
        findings.push(...scenarioResults.flatMap((result) => result.findings));
        const report = buildReport(
          findings,
          contractArg,
          contract.workflows.length,
          VERSION,
          scenarioResults,
        );
        process.stdout.write(serializeReport(report, format));
        process.exitCode = report.summary.detected > 0 ? 1 : 0;
      } catch (error) {
        if (error instanceof AnalysisError) {
          process.stderr.write(`${error.diagnostics.join("\n")}\n`);
        } else {
          process.stderr.write(`${contractArg}: analysis failed: ${error instanceof Error ? error.message : String(error)}\n`);
        }
        process.exitCode = 2;
      }
    }
  }
} else {
  unsupported();
}
