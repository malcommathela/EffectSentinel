import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Contract, NormalizedWorkflow } from "./contract.js";
import { createFinding, type Finding, type FindingStatus } from "./findings.js";
import { redact } from "./reporting.js";

export const DUPLICATE_DELIVERY_RULE_ID = "SC001";
export const AMBIGUOUS_OUTCOME_RULE_ID = "SC002";

const IMPLEMENTED_SCENARIOS = new Set(["duplicate_delivery", "provider_commit_then_timeout"]);
const OPERATION_ID = "op-stable-1";

export interface TraceEvent {
  seq: number;
  tick: number;
  type: string;
  detail: string;
}

export interface ScenarioResult {
  workflow: string;
  scenario: string;
  status: FindingStatus;
  trace: TraceEvent[];
  findings: Finding[];
}

export class ProviderTimeoutError extends Error {
  constructor() {
    super("provider timed out after commit");
    this.name = "ProviderTimeoutError";
  }
}

export interface CaptureRequest {
  key: string;
  operation: string;
}

export interface CaptureResult {
  status: "captured";
  deduplicated: boolean;
}

type TraceSink = (type: string, detail: string) => void;

export class FakeProvider {
  readonly commits: CaptureRequest[] = [];
  private readonly committedKeys = new Set<string>();
  private faultUsed = false;

  constructor(
    private readonly faultAfterCommitOnce: boolean,
    private readonly trace: TraceSink,
  ) {}

  async capture(request: CaptureRequest): Promise<CaptureResult> {
    if (!request || typeof request.key !== "string" || request.key.length === 0) {
      throw new TypeError("provider.capture requires a non-empty string key");
    }
    if (typeof request.operation !== "string" || request.operation.length === 0) {
      throw new TypeError("provider.capture requires a non-empty string operation");
    }
    this.trace("provider.capture.request", `key=${request.key} operation=${request.operation}`);
    if (this.committedKeys.has(request.key)) {
      this.trace("provider.capture.deduplicated", `key=${request.key}`);
      return { status: "captured", deduplicated: true };
    }
    this.committedKeys.add(request.key);
    this.commits.push({ key: request.key, operation: request.operation });
    this.trace("provider.capture.commit", `key=${request.key} operation=${request.operation}`);
    if (this.faultAfterCommitOnce && !this.faultUsed) {
      this.faultUsed = true;
      this.trace("provider.capture.timeout_after_commit", `key=${request.key}`);
      throw new ProviderTimeoutError();
    }
    return { status: "captured", deduplicated: false };
  }
}

export interface ScenarioDeps {
  provider: FakeProvider;
  clock: { now(): number };
  ids: { next(): string };
}

type HandlerFunction = (event: unknown, deps: ScenarioDeps) => Promise<unknown> | unknown;

let loadCounter = 0;

function setPath(target: Record<string, unknown>, segments: string[], value: unknown): void {
  let current = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    if (typeof current[segment] !== "object" || current[segment] === null) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]] = value;
}

function syntheticEvent(workflow: NormalizedWorkflow, delivery: number): Record<string, unknown> {
  const tail = workflow.identity.operationId.split(".").slice(1);
  const event: Record<string, unknown> = {};
  if (tail.length > 0) {
    setPath(event, tail, OPERATION_ID);
  }
  const bodyObject: Record<string, unknown> = {};
  if (tail.length > 0) {
    setPath(bodyObject, tail, OPERATION_ID);
  }
  event.Records = [
    {
      messageId: `msg-${delivery}`,
      receiptHandle: `receipt-${delivery}`,
      body: JSON.stringify(bodyObject),
      attributes: {
        ApproximateReceiveCount: String(delivery),
        ApproximateFirstReceiveTime: "1700000000000",
      },
    },
  ];
  return event;
}

function scenarioFinding(
  ruleId: string,
  title: string,
  status: FindingStatus,
  workflow: string,
  message: string,
  evidence: string[],
  remediation: string,
): Finding {
  return createFinding({
    ruleId,
    severity: status === "detected" ? "error" : status === "passed" ? "info" : "warning",
    status,
    confidence: "high",
    title,
    message,
    workflow,
    evidence: evidence.map(redact),
    remediation,
  });
}

export async function runScenario(
  contract: Contract,
  contractDir: string,
  workflow: NormalizedWorkflow,
  scenario: string,
): Promise<ScenarioResult> {
  void contract;
  const trace: TraceEvent[] = [];
  const sink: TraceSink = (type, detail) => {
    const seq = trace.length + 1;
    trace.push({ seq, tick: seq, type, detail: redact(detail) });
  };
  const result = (status: FindingStatus, findings: Finding[]): ScenarioResult => ({
    workflow: workflow.id,
    scenario,
    status,
    trace,
    findings,
  });

  if (!IMPLEMENTED_SCENARIOS.has(scenario)) {
    return result("unverified", [
      scenarioFinding(
        scenario === "duplicate_delivery" ? DUPLICATE_DELIVERY_RULE_ID : AMBIGUOUS_OUTCOME_RULE_ID,
        "Scenario not implemented",
        "unverified",
        workflow.id,
        `scenario "${scenario}" is declared but not implemented by the runner`,
        [`Workflow "${workflow.id}" declares scenario "${scenario}".`],
        "Remove the scenario or wait for runner support; it is reported unverified rather than passed.",
      ),
    ]);
  }

  const isDuplicate = scenario === "duplicate_delivery";
  const ruleId = isDuplicate ? DUPLICATE_DELIVERY_RULE_ID : AMBIGUOUS_OUTCOME_RULE_ID;
  const title = isDuplicate ? "Duplicate delivery effect" : "Ambiguous outcome recovery";

  const handlerPath = resolve(contractDir, workflow.handler.file);
  let handlerFn: HandlerFunction | undefined;
  try {
    sink("handler.load", workflow.handler.file);
    loadCounter++;
    const mod = (await import(
      `${pathToFileURL(handlerPath).href}?run=${loadCounter}`
    )) as Record<string, unknown>;
    const candidate = mod[workflow.handler.exportName];
    if (typeof candidate === "function") {
      handlerFn = candidate as HandlerFunction;
    }
  } catch (error) {
    sink("handler.load_failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  }
  if (!handlerFn) {
    return result("unverified", [
      scenarioFinding(
        ruleId,
        title,
        "unverified",
        workflow.id,
        "handler could not be loaded as scenario instrumentation",
        [
          `Configured handler: ${workflow.handler.file}:${workflow.handler.exportName}`,
          ...trace.map((event) => `#${event.seq} ${event.type} ${event.detail}`),
        ],
        "Export the configured handler as a function accepting (event, deps) so the runner can invoke it explicitly.",
      ),
    ]);
  }

  const provider = new FakeProvider(scenario === "provider_commit_then_timeout", sink);
  let idCounter = 0;
  const deps: ScenarioDeps = {
    provider,
    clock: { now: () => trace.length },
    ids: { next: () => `synthetic-id-${++idCounter}` },
  };

  const deliveries = isDuplicate ? [1, 2] : [1];
  let handlerThrew = false;
  for (const delivery of deliveries) {
    const event = syntheticEvent(workflow, delivery);
    sink("delivery.start", `delivery=${delivery} messageId=msg-${delivery}`);
    try {
      await handlerFn(event, deps);
      sink("handler.returned", `delivery=${delivery}`);
    } catch (error) {
      handlerThrew = true;
      sink(
        "handler.threw",
        `delivery=${delivery} ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
      );
    }
  }

  const committedKeys = provider.commits.map((commit) => commit.key);
  const distinctKeys = [...new Set(committedKeys)];
  const traceEvidence = trace.map((event) => `#${event.seq} ${event.type} ${event.detail}`);
  const keysEvidence = `provider committed ${provider.commits.length} effect(s) with key(s): ${[...new Set(committedKeys)].join(", ") || "(none)"}`;

  if (distinctKeys.length > 1) {
    return result("detected", [
      scenarioFinding(
        ruleId,
        title,
        "detected",
        workflow.id,
        isDuplicate
          ? `duplicate delivery of the same logical operation produced ${distinctKeys.length} distinct provider effects`
          : `recovery after provider commit-then-timeout used a different provider key, producing ${distinctKeys.length} distinct effects for one logical operation`,
        [keysEvidence, ...traceEvidence],
        isDuplicate
          ? "Key provider effects by the stable business operation ID from the declared identity path, not by delivery-specific values."
          : "Retry or reconcile with the same stable provider operation key after an ambiguous timeout.",
      ),
    ]);
  }

  if (distinctKeys.length === 1 && !handlerThrew) {
    return result("passed", [
      scenarioFinding(
        ruleId,
        title,
        "passed",
        workflow.id,
        isDuplicate
          ? "duplicate deliveries produced a single provider effect for the logical operation"
          : "recovery after provider commit-then-timeout produced a single provider effect",
        [keysEvidence, ...traceEvidence],
        "No action required.",
      ),
    ]);
  }

  const reason =
    distinctKeys.length === 0
      ? "no provider effect was observed; the handler does not appear to use the explicit provider instrumentation"
      : "the handler threw during the scenario, so the effect outcome cannot be confirmed";
  return result("unverified", [
    scenarioFinding(
      ruleId,
      title,
      "unverified",
      workflow.id,
      `scenario outcome is unverified: ${reason}`,
      [keysEvidence, ...traceEvidence],
      "Invoke the fake provider through deps.provider with a stable key, or handle provider timeouts explicitly.",
    ),
  ]);
}

export async function runScenarios(
  contract: Contract,
  contractDir: string,
): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const workflow of contract.workflows) {
    for (const scenario of workflow.scenarios) {
      results.push(await runScenario(contract, contractDir, workflow, scenario));
    }
  }
  return results;
}
