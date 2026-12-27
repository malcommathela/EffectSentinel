import { sortFindings, type Finding } from "./findings.js";
import type { ScenarioResult } from "./scenarios.js";

export type ReportFormat = "text" | "json" | "sarif";

export interface ReportSummary {
  detected: number;
  unverified: number;
  passed: number;
  total: number;
}

export interface ReportScenario {
  workflow: string;
  scenario: string;
  status: ScenarioResult["status"];
  trace: ScenarioResult["trace"];
}

export interface Report {
  schemaVersion: 1;
  tool: { name: string; version: string };
  contract: { path: string; workflows: number };
  summary: ReportSummary;
  findings: Finding[];
  scenarios: ReportScenario[];
}

interface RuleMetadata {
  name: string;
  shortDescription: string;
  fullDescription: string;
}

const RULE_METADATA: Record<string, RuleMetadata> = {
  ES000: {
    name: "HandlerResolutionLimitation",
    shortDescription: "Handler could not be resolved for analysis",
    fullDescription:
      "The configured handler export could not be resolved to a supported function shape, so static rule evaluation was not performed for that workflow.",
  },
  SC001: {
    name: "DuplicateDeliveryEffect",
    shortDescription: "Duplicate delivery produced multiple provider effects",
    fullDescription:
      "Invoking the handler with duplicate deliveries of one logical operation produced more than one distinct provider effect, keyed inconsistently.",
  },
  SC002: {
    name: "AmbiguousOutcomeRecovery",
    shortDescription: "Recovery after commit-then-timeout used a different provider key",
    fullDescription:
      "After the provider committed and then timed out, recovery used a different provider operation key, creating a second logical effect for the same operation.",
  },
  ES001: {
    name: "UnstableOperationIdentity",
    shortDescription: "Operation identity derived from a delivery-specific field",
    fullDescription:
      "The declared logical operation identity is derived from a delivery-specific transport field (such as an SQS messageId or receiptHandle) instead of the contract's stable business-operation path, so duplicate deliveries can be treated as distinct operations.",
  },
};

export function redact(text: string): string {
  return text
    .replace(/\b(password|passwd|secret|token|api[_-]?key|authorization)\b(\s*[:=]\s*)\S+/gi, "$1$2[REDACTED]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]");
}

function redactFinding(finding: Finding): Finding {
  return {
    ...finding,
    title: redact(finding.title),
    message: redact(finding.message),
    evidence: finding.evidence.map(redact),
    remediation: finding.remediation ? redact(finding.remediation) : finding.remediation,
  };
}

export function buildReport(
  findings: readonly Finding[],
  contractPath: string,
  workflowCount: number,
  toolVersion: string,
  scenarioResults: readonly ScenarioResult[] = [],
): Report {
  const sorted = sortFindings(findings);
  const summary: ReportSummary = { detected: 0, unverified: 0, passed: 0, total: sorted.length };
  for (const finding of sorted) {
    summary[finding.status]++;
  }
  return {
    schemaVersion: 1,
    tool: { name: "EffectSentinel", version: toolVersion },
    contract: { path: redact(contractPath), workflows: workflowCount },
    summary,
    findings: sorted.map(redactFinding),
    scenarios: scenarioResults.map((result) => ({
      workflow: result.workflow,
      scenario: result.scenario,
      status: result.status,
      trace: result.trace.map((event) => ({ ...event, detail: redact(event.detail) })),
    })),
  };
}

export function toTextReport(report: Report): string {
  const lines = [
    `EffectSentinel ${report.tool.version}`,
    `Contract: ${report.contract.path}`,
    `Findings: ${report.summary.detected} detected, ${report.summary.unverified} unverified, ${report.summary.passed} passed`,
  ];
  for (const finding of report.findings) {
    const prefix = finding.location
      ? `${finding.location.file}:${finding.location.line}:${finding.location.column}: `
      : "";
    lines.push(`${prefix}${finding.severity} ${finding.ruleId} [${finding.status}] ${finding.message}`);
    lines.push(`  workflow: ${finding.workflow}`);
    for (const evidence of finding.evidence) {
      lines.push(`  evidence: ${evidence}`);
    }
    if (finding.remediation) {
      lines.push(`  remediation: ${finding.remediation}`);
    }
  }
  for (const scenario of report.scenarios) {
    lines.push(`Scenario ${scenario.scenario} [${scenario.status}] workflow=${scenario.workflow}`);
    for (const event of scenario.trace) {
      lines.push(`  #${event.seq} [${event.tick}] ${event.type} ${event.detail}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function serializeFinding(finding: Finding): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: finding.id,
    ruleId: finding.ruleId,
    severity: finding.severity,
    status: finding.status,
    confidence: finding.confidence,
    title: finding.title,
    message: finding.message,
    workflow: finding.workflow,
  };
  if (finding.effect !== undefined) out.effect = finding.effect;
  if (finding.location) {
    out.location = {
      file: finding.location.file,
      line: finding.location.line,
      column: finding.location.column,
    };
  }
  out.evidence = finding.evidence;
  if (finding.remediation !== undefined) out.remediation = finding.remediation;
  return out;
}

export function toJsonReport(report: Report): string {
  const payload = {
    schemaVersion: report.schemaVersion,
    tool: report.tool,
    contract: report.contract,
    summary: report.summary,
    findings: report.findings.map(serializeFinding),
    scenarios: report.scenarios,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function sarifLevel(finding: Finding): string {
  if (finding.severity === "error") return "error";
  if (finding.severity === "warning") return "warning";
  return "note";
}

export function toSarifReport(report: Report): string {
  const included = report.findings.filter((finding) => finding.status !== "passed");
  const ruleIds = [...new Set(included.map((finding) => finding.ruleId))].sort();
  const payload = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: report.tool.name,
            version: report.tool.version,
            rules: ruleIds.map((ruleId) => {
              const meta = RULE_METADATA[ruleId];
              return {
                id: ruleId,
                name: meta?.name ?? ruleId,
                shortDescription: { text: meta?.shortDescription ?? ruleId },
                fullDescription: { text: meta?.fullDescription ?? ruleId },
              };
            }),
          },
        },
        results: included.map((finding) => {
          const result: Record<string, unknown> = {
            ruleId: finding.ruleId,
            level: sarifLevel(finding),
            message: { text: finding.message },
          };
          if (finding.location) {
            result.locations = [
              {
                physicalLocation: {
                  artifactLocation: { uri: finding.location.file },
                  region: {
                    startLine: finding.location.line,
                    startColumn: finding.location.column,
                  },
                },
              },
            ];
          }
          return result;
        }),
      },
    ],
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function serializeReport(report: Report, format: ReportFormat): string {
  if (format === "json") return toJsonReport(report);
  if (format === "sarif") return toSarifReport(report);
  return toTextReport(report);
}
