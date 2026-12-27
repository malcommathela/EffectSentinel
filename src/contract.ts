import { existsSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { parseDocument } from "yaml";

export const SCENARIOS = [
  "duplicate_delivery",
  "concurrent_duplicate",
  "provider_commit_then_timeout",
  "partial_batch_failure",
  "out_of_order_event",
] as const;

export type Scenario = (typeof SCENARIOS)[number];

export interface NormalizedWorkflow {
  id: string;
  handler: { file: string; exportName: string };
  identity: { operationId: string };
  scenarios: Scenario[];
}

export interface Contract {
  version: 1;
  source: { tsconfig: string };
  workflows: NormalizedWorkflow[];
}

export class ContractError extends Error {
  readonly diagnostics: string[];

  constructor(diagnostics: string[]) {
    super(diagnostics.join("\n"));
    this.name = "ContractError";
    this.diagnostics = diagnostics;
  }
}

type RecordValue = Record<string, unknown>;

const ROOT_KEYS = ["version", "source", "workflows"];
const SOURCE_KEYS = ["tsconfig"];
const DEFAULT_TSCONFIG = "tsconfig.json";
const WORKFLOW_KEYS = ["id", "handler", "identity", "scenarios"];
const IDENTITY_KEYS = ["operation_id"];
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function lineColAt(source: string, index: number): { line: number; col: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === "\n") {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, col: index - lineStart + 1 };
}

export function parseContract(source: string, contractDir: string, displayPath: string): Contract {
  const doc = parseDocument(source);

  if (doc.errors.length > 0) {
    throw new ContractError(
      doc.errors.map((error) => {
        const at = error.linePos?.[0] ?? lineColAt(source, error.pos?.[0] ?? 0);
        return `${displayPath}:${at.line}:${at.col}: ${error.message.split("\n")[0].replace(/:$/, "")}`;
      }),
    );
  }

  let data: unknown;
  try {
    data = doc.toJS();
  } catch (error) {
    throw new ContractError([`${displayPath}: ${error instanceof Error ? error.message : String(error)}`]);
  }

  const errors: string[] = [];
  const diag = (segments: (string | number)[], yamlPath: string, message: string) => {
    let location = displayPath;
    try {
      const node = doc.getIn(segments, true) as { range?: readonly number[] } | undefined;
      if (node?.range) {
        const { line, col } = lineColAt(source, node.range[0]);
        location = `${displayPath}:${line}:${col}`;
      }
    } catch {
      location = displayPath;
    }
    errors.push(yamlPath ? `${location}: ${yamlPath}: ${message}` : `${location}: ${message}`);
  };

  const checkKeys = (record: RecordValue, allowed: string[], segments: (string | number)[], label: string) => {
    for (const key of Object.keys(record)) {
      if (!allowed.includes(key)) {
        diag([...segments, key], label ? `${label}.${key}` : key, `unknown field "${key}"`);
      }
    }
  };

  const requiredString = (record: RecordValue, key: string, segments: (string | number)[], label: string): string | undefined => {
    const yamlPath = label ? `${label}.${key}` : key;
    if (!(key in record)) {
      diag([...segments, key], yamlPath, `missing required field "${key}"`);
      return undefined;
    }
    const value = record[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      diag([...segments, key], yamlPath, `"${key}" must be a non-empty string`);
      return undefined;
    }
    return value;
  };

  if (!isRecord(data)) {
    throw new ContractError([`${displayPath}: contract must be a mapping`]);
  }

  checkKeys(data, ROOT_KEYS, [], "");

  if (!("version" in data)) {
    diag(["version"], "version", `missing required field "version"`);
  } else if (data.version !== 1) {
    diag(["version"], "version", `unsupported version ${JSON.stringify(data.version)}: expected 1`);
  }

  let tsconfig = DEFAULT_TSCONFIG;
  if ("source" in data) {
    if (!isRecord(data.source)) {
      diag(["source"], "source", `"source" must be a mapping`);
    } else {
      checkKeys(data.source, SOURCE_KEYS, ["source"], "source");
      const raw = requiredString(data.source, "tsconfig", ["source"], "source");
      if (raw === undefined) {
        tsconfig = "";
      } else {
        const resolved = resolve(contractDir, raw);
        let isFile = false;
        try {
          isFile = existsSync(resolved) && statSync(resolved).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) {
          diag(["source", "tsconfig"], "source.tsconfig", `tsconfig file not found "${raw}" (resolved to ${resolved})`);
        } else {
          tsconfig = relative(contractDir, resolved).split(sep).join("/");
        }
      }
    }
  }

  const workflows: NormalizedWorkflow[] = [];
  const seenIds = new Set<string>();

  if (!("workflows" in data)) {
    diag(["workflows"], "workflows", `missing required field "workflows"`);
  } else if (!Array.isArray(data.workflows) || data.workflows.length === 0) {
    diag(["workflows"], "workflows", `"workflows" must be a non-empty array`);
  } else {
    data.workflows.forEach((entry, index) => {
      const before = errors.length;
      const segments: (string | number)[] = ["workflows", index];
      const label = `workflows[${index}]`;

      if (!isRecord(entry)) {
        diag(segments, label, "workflow must be a mapping");
        return;
      }
      checkKeys(entry, WORKFLOW_KEYS, segments, label);

      const id = requiredString(entry, "id", segments, label);
      if (id !== undefined) {
        if (seenIds.has(id)) {
          diag([...segments, "id"], `${label}.id`, `duplicate workflow id "${id}"`);
        } else {
          seenIds.add(id);
        }
      }

      let handler: NormalizedWorkflow["handler"] | undefined;
      const handlerRef = requiredString(entry, "handler", segments, label);
      if (handlerRef !== undefined) {
        const sepIndex = handlerRef.lastIndexOf(":");
        const filePart = sepIndex > 0 ? handlerRef.slice(0, sepIndex) : "";
        const exportName = sepIndex > 0 ? handlerRef.slice(sepIndex + 1) : "";
        if (!filePart || !IDENTIFIER.test(exportName)) {
          diag([...segments, "handler"], `${label}.handler`, `invalid handler reference "${handlerRef}": expected "<path>:<exportName>"`);
        } else {
          const resolved = resolve(contractDir, filePart);
          let isFile = false;
          try {
            isFile = existsSync(resolved) && statSync(resolved).isFile();
          } catch {
            isFile = false;
          }
          if (!isFile) {
            diag([...segments, "handler"], `${label}.handler`, `handler file not found "${filePart}" (resolved to ${resolved})`);
          } else {
            handler = {
              file: relative(contractDir, resolved).split(sep).join("/"),
              exportName,
            };
          }
        }
      }

      let operationId: string | undefined;
      if (!("identity" in entry)) {
        diag([...segments, "identity"], `${label}.identity`, `missing required field "identity"`);
      } else if (!isRecord(entry.identity)) {
        diag([...segments, "identity"], `${label}.identity`, `"identity" must be a mapping`);
      } else {
        checkKeys(entry.identity, IDENTITY_KEYS, [...segments, "identity"], `${label}.identity`);
        const raw = requiredString(entry.identity, "operation_id", [...segments, "identity"], `${label}.identity`);
        if (raw !== undefined) {
          if (raw.split(".").every((part) => IDENTIFIER.test(part))) {
            operationId = raw;
          } else {
            diag(
              [...segments, "identity", "operation_id"],
              `${label}.identity.operation_id`,
              `invalid identity property path "${raw}": expected dot-separated identifiers (e.g. event.data.paymentOperationId)`,
            );
          }
        }
      }

      let scenarios: Scenario[] = [];
      if ("scenarios" in entry) {
        if (!Array.isArray(entry.scenarios)) {
          diag([...segments, "scenarios"], `${label}.scenarios`, `"scenarios" must be an array`);
        } else {
          const seen = new Set<string>();
          for (const [at, scenario] of entry.scenarios.entries()) {
            if (typeof scenario !== "string" || !(SCENARIOS as readonly string[]).includes(scenario)) {
              diag([...segments, "scenarios", at], `${label}.scenarios[${at}]`, `unsupported scenario ${JSON.stringify(scenario)}: expected one of ${SCENARIOS.join(", ")}`);
            } else if (seen.has(scenario)) {
              diag([...segments, "scenarios", at], `${label}.scenarios[${at}]`, `duplicate scenario "${scenario}"`);
            } else {
              seen.add(scenario);
              scenarios.push(scenario as Scenario);
            }
          }
        }
      }

      if (errors.length === before && id !== undefined && handler !== undefined && operationId !== undefined) {
        workflows.push({ id, handler, identity: { operationId }, scenarios });
      }
    });
  }

  if (errors.length > 0) {
    throw new ContractError(errors);
  }
  return { version: 1, source: { tsconfig }, workflows };
}
