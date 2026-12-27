import ts from "typescript";
import { locationOf, walk, type AnalysisContext, type ResolvedHandler, type Rule } from "./analysis.js";
import { createFinding, type Finding } from "./findings.js";

export const ES001_RULE_ID = "ES001";

const UNSTABLE_FIELDS = new Set(["messageId", "receiptHandle"]);
const UNSTABLE_ATTRIBUTE_FIELDS = new Set([
  "ApproximateReceiveCount",
  "ApproximateFirstReceiveTime",
]);
const ARRAY_MARKER = "[]";
const BODY_MARKER = "$body";
const OPAQUE = Symbol("opaque");

type Resolution = string[] | typeof OPAQUE | null;

interface BindingInfo {
  key: string;
  declName: ts.Node;
  initializer?: ts.Node;
  sourceExpr?: ts.Node;
  sourceProp?: string;
  prefixPath?: string[];
}

function symbolKey(symbol: ts.Symbol): string {
  const decl = symbol.getDeclarations()?.[0];
  return decl ? `${decl.pos}:${decl.end}:${symbol.name}` : symbol.name;
}

function unwrap(node: ts.Node): ts.Node {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAwaitExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function unstableFieldOf(path: string[]): string | undefined {
  for (let i = 0; i < path.length; i++) {
    if (UNSTABLE_FIELDS.has(path[i])) {
      return path[i];
    }
    if (path[i] === "attributes" && path[i + 1] && UNSTABLE_ATTRIBUTE_FIELDS.has(path[i + 1])) {
      return `attributes.${path[i + 1]}`;
    }
    if (path[i] === BODY_MARKER) {
      return undefined;
    }
  }
  return undefined;
}

export function es001(context: AnalysisContext, handler: ResolvedHandler): Finding[] {
  const { checker } = context;
  const workflow = handler.workflow;
  const callable = handler.callable;
  const declared = workflow.identity.operationId;
  const declaredSegments = declared.split(".");
  const declaredTail = declaredSegments.slice(1);
  const declaredVariants = new Set([
    declaredSegments.join("."),
    declaredTail.join("."),
    [BODY_MARKER, ...declaredTail].join("."),
  ]);

  const base = {
    ruleId: ES001_RULE_ID,
    workflow: workflow.id,
    title: "Unstable operation identity",
  };
  const unverified = (message: string, evidence: string[], node?: ts.Node): Finding =>
    createFinding({
      ...base,
      severity: "warning",
      status: "unverified",
      confidence: "low",
      message,
      location: node ? locationOf(context, handler.file, node) : undefined,
      evidence,
      remediation: `Derive the operation identity from the declared path "${declared}" using a supported shape (event or SQS record fields, destructuring, or JSON.parse(record.body)).`,
    });

  if (!callable || callable.parameters.length === 0) {
    return [
      unverified(
        "handler has no event parameter, so the declared operation identity cannot be traced",
        [`Contract declares operation_id "${declared}" for workflow "${workflow.id}".`],
      ),
    ];
  }

  const bindings = new Map<string, BindingInfo>();
  const declNameKeys = new Set<string>();
  const usages = new Map<string, ts.Identifier[]>();

  const keyOfNode = (name: ts.Node): string | undefined => {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol ? symbolKey(symbol) : undefined;
  };

  const elementProp = (pattern: ts.BindingPattern, element: ts.BindingElement): string => {
    if (!ts.isObjectBindingPattern(pattern)) return ARRAY_MARKER;
    if (element.propertyName && ts.isIdentifier(element.propertyName)) return element.propertyName.text;
    return ts.isIdentifier(element.name) ? element.name.text : ARRAY_MARKER;
  };

  const registerPatternFromPath = (pattern: ts.BindingName, prefix: string[]) => {
    if (ts.isIdentifier(pattern)) {
      const key = keyOfNode(pattern);
      if (key) bindings.set(key, { key, declName: pattern, prefixPath: prefix });
      return;
    }
    for (const element of pattern.elements) {
      if (!ts.isOmittedExpression(element)) {
        registerPatternFromPath(element.name, [...prefix, elementProp(pattern, element)]);
      }
    }
  };

  const registerPatternFromExpr = (pattern: ts.BindingName, source: ts.Node) => {
    if (ts.isIdentifier(pattern)) {
      const key = keyOfNode(pattern);
      if (key) bindings.set(key, { key, declName: pattern, sourceExpr: source });
      return;
    }
    for (const element of pattern.elements) {
      if (!ts.isOmittedExpression(element)) {
        const prop = elementProp(pattern, element);
        if (ts.isIdentifier(element.name)) {
          const key = keyOfNode(element.name);
          if (key) bindings.set(key, { key, declName: element.name, sourceExpr: source, sourceProp: prop });
        } else {
          registerPatternFromExpr(element.name, source);
        }
      }
    }
  };

  const param = callable.parameters[0];
  let paramKey: string | undefined;
  if (ts.isIdentifier(param.name)) {
    paramKey = keyOfNode(param.name);
  } else {
    registerPatternFromPath(param.name, []);
  }

  walk(callable, (node) => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name)) {
        const key = keyOfNode(node.name);
        if (key && node.initializer) {
          bindings.set(key, { key, declName: node.name, initializer: node.initializer });
        }
      } else if (node.initializer) {
        registerPatternFromExpr(node.name, node.initializer);
      }
    }
  });
  for (const binding of bindings.values()) {
    declNameKeys.add(`${binding.declName.pos}:${binding.declName.end}`);
  }

  function resolveSymbol(key: string, seen: Set<string>): Resolution {
    if (paramKey === key) return [];
    const binding = bindings.get(key);
    if (!binding || seen.has(key)) return null;
    seen.add(key);
    if (binding.prefixPath) return binding.prefixPath;
    if (binding.sourceExpr) {
      const base = resolveExpr(binding.sourceExpr, seen);
      if (base === null || base === OPAQUE) return base;
      return binding.sourceProp ? [...base, binding.sourceProp] : base;
    }
    if (binding.initializer) return resolveExpr(binding.initializer, seen);
    return null;
  }

  function isConsoleCallee(expression: ts.Node): boolean {
    const unwrapped = unwrap(expression);
    if (!ts.isPropertyAccessExpression(unwrapped)) return false;
    const object = unwrap(unwrapped.expression);
    return ts.isIdentifier(object) && object.text === "console" && resolveSymbolByNode(object) === null;
  }

  function resolveSymbolByNode(node: ts.Node): Resolution {
    if (!ts.isIdentifier(node)) return null;
    const key = keyOfNode(node);
    return key ? resolveSymbol(key, new Set()) : null;
  }

  function resolveExpr(node: ts.Node, seen: Set<string>): Resolution {
    const expr = unwrap(node);
    if (ts.isIdentifier(expr)) {
      const key = keyOfNode(expr);
      return key ? resolveSymbol(key, seen) : null;
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const base = resolveExpr(expr.expression, seen);
      if (base === null || base === OPAQUE) return base;
      return [...base, expr.name.text];
    }
    if (ts.isElementAccessExpression(expr)) {
      const base = resolveExpr(expr.expression, seen);
      if (base === null || base === OPAQUE) return base;
      if (ts.isNumericLiteral(expr.argumentExpression)) return [...base, ARRAY_MARKER];
      if (ts.isStringLiteral(expr.argumentExpression)) return [...base, expr.argumentExpression.text];
      return OPAQUE;
    }
    if (ts.isCallExpression(expr)) {
      if (isConsoleCallee(expr.expression)) return null;
      const callee = unwrap(expr.expression);
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === "parse" &&
        ts.isIdentifier(unwrap(callee.expression)) &&
        (unwrap(callee.expression) as ts.Identifier).text === "JSON" &&
        resolveSymbolByNode(unwrap(callee.expression)) === null &&
        expr.arguments.length === 1
      ) {
        const arg = resolveExpr(expr.arguments[0], seen);
        if (arg !== null && arg !== OPAQUE && arg[arg.length - 1] === "body") {
          return [BODY_MARKER];
        }
        return arg === null ? null : OPAQUE;
      }
      const args = expr.arguments.map((arg) => resolveExpr(arg, seen));
      if (args.some((arg) => arg !== null)) return OPAQUE;
      const calleeBase = resolveExpr(callee, seen);
      return calleeBase === null ? null : OPAQUE;
    }
    if (ts.isBinaryExpression(expr)) {
      if (
        expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        const left = resolveExpr(expr.left, seen);
        if (left !== null) return left;
        return resolveExpr(expr.right, seen);
      }
      const left = resolveExpr(expr.left, seen);
      const right = resolveExpr(expr.right, seen);
      return left !== null || right !== null ? OPAQUE : null;
    }
    if (ts.isObjectLiteralExpression(expr) || ts.isArrayLiteralExpression(expr)) {
      const parts = ts.isObjectLiteralExpression(expr)
        ? expr.properties.map((prop) => resolveExpr(prop, seen))
        : expr.elements.map((element) => resolveExpr(element, seen));
      return parts.some((part) => part !== null) ? OPAQUE : null;
    }
    if (ts.isTemplateExpression(expr)) {
      const spans = expr.templateSpans.map((span) => resolveExpr(span.expression, seen));
      return spans.some((part) => part !== null) ? OPAQUE : null;
    }
    return null;
  }

  walk(callable, (node) => {
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      const resolved = resolveExpr(node.expression, new Set());
      if (resolved !== null && resolved !== OPAQUE) {
        for (const decl of node.initializer.declarations) {
          registerPatternFromPath(decl.name, [...resolved, ARRAY_MARKER]);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (
        ts.isPropertyAccessExpression(callee) &&
        (callee.name.text === "forEach" || callee.name.text === "map")
      ) {
        const resolved = resolveExpr(callee.expression, new Set());
        const callback = node.arguments[0] ? unwrap(node.arguments[0]) : undefined;
        if (
          resolved !== null &&
          resolved !== OPAQUE &&
          callback &&
          (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) &&
          callback.parameters[0]
        ) {
          registerPatternFromPath(callback.parameters[0].name, [...resolved, ARRAY_MARKER]);
        }
      }
    }
  });
  for (const binding of bindings.values()) {
    declNameKeys.add(`${binding.declName.pos}:${binding.declName.end}`);
  }

  const isConsoleUse = (node: ts.Node): boolean => {
    let current: ts.Node = node;
    while (current.parent) {
      const parent = current.parent;
      if (
        ts.isCallExpression(parent) &&
        current !== unwrap(parent.expression) &&
        isConsoleCallee(parent.expression)
      ) {
        return true;
      }
      if (parent !== callable && ts.isFunctionLike(parent)) {
        return false;
      }
      current = parent;
    }
    return false;
  };

  walk(callable, (node) => {
    if (ts.isIdentifier(node) && !declNameKeys.has(`${node.pos}:${node.end}`)) {
      const key = keyOfNode(node);
      if (key && (bindings.has(key) || key === paramKey)) {
        const list = usages.get(key) ?? [];
        list.push(node);
        usages.set(key, list);
      }
    }
  });

  const hasNonConsoleUse = (key: string): boolean =>
    (usages.get(key) ?? []).some((usage) => !isConsoleUse(usage));

  const matchesDeclared = (resolution: Resolution): boolean =>
    resolution !== null &&
    resolution !== OPAQUE &&
    declaredVariants.has(resolution.join("."));

  let declaredNode: ts.Node | undefined;
  const detected: { node: ts.Node; field: string; path: string }[] = [];
  const opaque: ts.Node[] = [];
  const seenDetected = new Set<string>();

  const noteDetected = (node: ts.Node, resolution: string[]) => {
    const field = unstableFieldOf(resolution);
    if (!field) return;
    const key = `${node.pos}:${node.end}`;
    if (!seenDetected.has(key)) {
      seenDetected.add(key);
      detected.push({ node, field, path: resolution.join(".") });
    }
  };

  for (const binding of bindings.values()) {
    const resolution = resolveSymbol(binding.key, new Set());
    if (resolution === null) continue;
    const node = binding.initializer ?? binding.declName;
    if (matchesDeclared(resolution) && !declaredNode) {
      declaredNode = binding.initializer ?? binding.declName;
    }
    if (resolution === OPAQUE) {
      if (hasNonConsoleUse(binding.key)) opaque.push(node);
      continue;
    }
    if (unstableFieldOf(resolution) && hasNonConsoleUse(binding.key)) {
      noteDetected(node, resolution);
    }
  }

  walk(callable, (node) => {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const parent = node.parent ? unwrap(node.parent) : undefined;
    if (parent && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))) return;
    if (parent && ts.isVariableDeclaration(parent)) return;
    const resolution = resolveExpr(node, new Set());
    if (resolution === null) return;
    if (matchesDeclared(resolution) && !declaredNode) {
      declaredNode = node;
    }
    if (resolution === OPAQUE) {
      if (!isConsoleUse(node)) opaque.push(node);
      return;
    }
    if (unstableFieldOf(resolution) && !isConsoleUse(node)) {
      noteDetected(node, resolution);
    }
  });

  const contractEvidence = `Contract declares operation_id "${declared}" for workflow "${workflow.id}".`;

  if (detected.length > 0 && declaredNode) {
    const first = detected[0];
    return [
      unverified(
        "handler reads both the declared operation identity and a delivery-specific field; which value is used as the logical operation identity is ambiguous",
        [
          contractEvidence,
          `Delivery-specific expression: ${first.node.getText()}`,
          `Resolved source path: ${first.path}`,
        ],
        first.node,
      ),
    ];
  }

  if (detected.length > 0) {
    return detected.map(({ node, field, path }) =>
      createFinding({
        ...base,
        severity: "error",
        status: "detected",
        confidence: "high",
        message: `operation identity is derived from delivery-specific field "${field}" instead of the declared stable path "${declared}"`,
        location: locationOf(context, handler.file, node),
        evidence: [
          contractEvidence,
          `Resolved source expression: ${node.getText()}`,
          `Resolved from delivery-specific transport field "${field}" (path: ${path}); transport fields such as SQS messageId/receiptHandle differ between deliveries of the same logical operation.`,
        ],
        remediation: `Derive the operation identity from the declared path "${declared}" (for example the parsed message body) so duplicate deliveries share one logical operation.`,
      }),
    );
  }

  if (declaredNode) {
    return [
      createFinding({
        ...base,
        severity: "info",
        status: "passed",
        confidence: "high",
        message: `handler reads the declared operation identity path "${declared}"`,
        location: locationOf(context, handler.file, declaredNode),
        evidence: [contractEvidence, `Resolved source expression: ${declaredNode.getText()}`],
        remediation: "No action required for ES001.",
      }),
    ];
  }

  if (opaque.length > 0) {
    return [
      unverified(
        "the operation identity derivation could not be traced through a supported shape (custom call or unsupported expression)",
        [contractEvidence, `Unresolved expression: ${opaque[0].getText()}`],
        opaque[0],
      ),
    ];
  }

  return [
    unverified(
      `the declared operation identity path "${declared}" is never read by the handler`,
      [contractEvidence],
      callable,
    ),
  ];
}

export const ES001_RULES: Rule[] = [es001];
