#!/usr/bin/env node
const VERSION = "0.1.0";

const HELP = `Usage: effect-sentinel [options]

Options:
  --help     Show this help message
  --version  Show version

Exit codes:
  0  Successful invocation
  2  Invalid or unsupported invocation
`;

const args = process.argv.slice(2);

if (args.length === 1 && args[0] === "--help") {
  process.stdout.write(HELP);
} else if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${VERSION}\n`);
} else {
  const detail = args.length > 0 ? ` ${args.join(" ")}` : "";
  process.stderr.write(`error: unsupported invocation${detail}\n\n${HELP}`);
  process.exitCode = 2;
}
