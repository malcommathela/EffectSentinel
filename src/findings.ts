import { createHash } from "node:crypto";

export type Severity = "error" | "warning" | "info";
export type FindingStatus = "detected" | "unverified" | "passed";
export type Confidence = "high" | "medium" | "low";

export interface SourceLocation {
  file: string;
  line: number;
  column: number;
}

export interface Finding {
  id: string;
  ruleId: string;
  severity: Severity;
  status: FindingStatus;
  confidence: Confidence;
  title: string;
  message: string;
  workflow: string;
  effect?: string;
  location?: SourceLocation;
  evidence: string[];
  remediation?: string;
}

export type FindingInput = Omit<Finding, "id">;

export function stableFindingId(input: FindingInput): string {
  const parts = [
    input.ruleId,
    input.workflow,
    input.effect ?? "",
    input.location?.file ?? "",
    String(input.location?.line ?? ""),
    String(input.location?.column ?? ""),
    input.message,
  ];
  return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);
}

export function createFinding(input: FindingInput): Finding {
  return { ...input, id: stableFindingId(input), evidence: [...input.evidence] };
}

export function compareFindings(a: Finding, b: Finding): number {
  const ka = [
    a.location ? 0 : 1,
    a.location?.file ?? "",
    a.location?.line ?? 0,
    a.location?.column ?? 0,
    a.ruleId,
    a.workflow,
    a.effect ?? "",
    a.message,
    a.id,
  ];
  const kb = [
    b.location ? 0 : 1,
    b.location?.file ?? "",
    b.location?.line ?? 0,
    b.location?.column ?? 0,
    b.ruleId,
    b.workflow,
    b.effect ?? "",
    b.message,
    b.id,
  ];
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return 0;
}

export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(compareFindings);
}
