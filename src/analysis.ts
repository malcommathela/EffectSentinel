import { existsSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import ts from "typescript";
import type { Contract, NormalizedWorkflow } from "./contract.js";
import { createFinding, sortFindings, type Finding, type SourceLocation } from "./findings.js";

export const INFRASTRUCTURE_RULE_ID = "ES000";

export interface ResolvedHandler {
  workflow: NormalizedWorkflow;
  file: string;
  relativeFile: string;
  exportName: string;
  sourceFile?: ts.SourceFile;
  exportSymbol?: ts.Symbol;
  declaration?: ts.Declaration;
  callable?: ts.SignatureDeclaration;
  problems: Finding[];
}

export interface AnalysisContext {
  contract: Contract;
  contractDir: string;
  program: ts.Program;
  checker: ts.TypeChecker;
  handlers: Map<string, ResolvedHandler>;
}

export type Rule = (context: AnalysisContext, handler: ResolvedHandler) => Finding[];

export const RULES: Rule[] = [];

export class AnalysisError extends Error {
  readonly diagnostics: string[];

  constructor(diagnostics: string[]) {
    super(diagnostics.join("\n"));
    this.name = "AnalysisError";
    this.diagnostics = diagnostics;
  }
}

export function toRelativePosix(fromDir: string, file: string): string {
  return relative(fromDir, file).split(sep).join("/");
}

export function locationOf(context: AnalysisContext, file: string, node: ts.Node): SourceLocation {
  const { line, character } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
  return { file: toRelativePosix(context.contractDir, file), line: line + 1, column: character + 1 };
}

export function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false);
}

function callableOf(declaration: ts.Declaration): ts.SignatureDeclaration | undefined {
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) {
    return declaration;
  }
  if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
    if (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)) {
      return declaration.initializer;
    }
  }
  return undefined;
}

function findExportDeclaration(sourceFile: ts.SourceFile, exportName: string, checker: ts.TypeChecker): ts.Declaration | undefined {
  let found: ts.Declaration | undefined;
  for (const statement of sourceFile.statements) {
    if (found) break;
    if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isVariableStatement(statement)) &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    ) {
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === exportName) {
            found = decl;
            break;
          }
        }
      } else if (statement.name?.text === exportName) {
        found = statement;
      }
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        if (element.name.text === exportName) {
          const symbol = checker.getSymbolAtLocation(element.name);
          const target = symbol && symbol.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(symbol)
            : symbol;
          found = target?.getDeclarations()?.[0] ?? element;
          break;
        }
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals && exportName === "default") {
      found = statement.expression as unknown as ts.Declaration;
    }
  }
  return found;
}

function resolveHandler(context: AnalysisContext, workflow: NormalizedWorkflow): ResolvedHandler {
  const file = resolve(context.contractDir, workflow.handler.file);
  const base: ResolvedHandler = {
    workflow,
    file,
    relativeFile: workflow.handler.file,
    exportName: workflow.handler.exportName,
    problems: [],
  };
  const problem = (message: string, evidence: string[], location?: SourceLocation) =>
    createFinding({
      ruleId: INFRASTRUCTURE_RULE_ID,
      severity: "warning",
      status: "unverified",
      confidence: "medium",
      title: "Handler resolution limitation",
      message,
      workflow: workflow.id,
      location,
      evidence,
      remediation: "Export the configured handler as a named function or const arrow function from the configured handler file.",
    });

  const sourceFile = context.program
    .getSourceFiles()
    .find((candidate) => resolve(candidate.fileName) === file);
  if (!sourceFile) {
    base.problems.push(
      problem(
        `handler file "${workflow.handler.file}" is not part of the TypeScript program`,
        [`Configured handler: ${workflow.handler.file}:${workflow.handler.exportName}`],
      ),
    );
    return base;
  }
  base.sourceFile = sourceFile;

  let declaration: ts.Declaration | undefined;
  let exportSymbol: ts.Symbol | undefined;
  const moduleSymbol = context.checker.getSymbolAtLocation(sourceFile);
  if (moduleSymbol) {
    exportSymbol = context.checker
      .getExportsOfModule(moduleSymbol)
      .find((symbol) => symbol.name === workflow.handler.exportName);
    if (exportSymbol && checkerAlias(context.checker, exportSymbol)) {
      exportSymbol = context.checker.getAliasedSymbol(exportSymbol);
    }
    declaration = exportSymbol?.getDeclarations()?.[0];
  }
  declaration ??= findExportDeclaration(sourceFile, workflow.handler.exportName, context.checker);
  if (!declaration) {
    base.problems.push(
      problem(
        `handler export "${workflow.handler.exportName}" was not found in "${workflow.handler.file}"`,
        [`Configured handler: ${workflow.handler.file}:${workflow.handler.exportName}`],
      ),
    );
    return base;
  }
  base.exportSymbol = exportSymbol;
  base.declaration = declaration;

  const callable = callableOf(declaration);
  if (!callable) {
    base.problems.push(
      problem(
        `handler export "${workflow.handler.exportName}" is not a supported function shape`,
        [
          `Configured handler: ${workflow.handler.file}:${workflow.handler.exportName}`,
          `Resolved declaration kind: ${ts.SyntaxKind[declaration.kind]}`,
        ],
        locationOf(context, file, declaration),
      ),
    );
    return base;
  }
  base.callable = callable;
  return base;
}

function checkerAlias(checker: ts.TypeChecker, symbol: ts.Symbol): boolean {
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0;
}

export function createAnalysis(contract: Contract, contractDir: string): AnalysisContext {
  const tsconfigPath = resolve(contractDir, contract.source.tsconfig).split(sep).join("/");
  if (!isFile(tsconfigPath)) {
    throw new AnalysisError([
      `${contract.source.tsconfig}: tsconfig file not found (resolved to ${tsconfigPath})`,
    ]);
  }
  const parsed = ts.getParsedCommandLineOfConfigFile(tsconfigPath, {}, Object.assign({}, ts.sys, { onUnRecoverableConfigFileDiagnostic: () => undefined }));
  if (!parsed || parsed.errors.length > 0) {
    const diagnostics = (parsed?.errors ?? []).map(
      (error) => ts.flattenDiagnosticMessageText(error.messageText, " "),
    );
    throw new AnalysisError(diagnostics.length > 0 ? diagnostics : [`${contract.source.tsconfig}: invalid tsconfig`]);
  }

  const handlerFiles = contract.workflows.map((workflow) =>
    resolve(contractDir, workflow.handler.file),
  );
  const rootNames = [...new Set([...parsed.fileNames, ...handlerFiles])];
  const program = ts.createProgram({ rootNames, options: parsed.options });
  const context: AnalysisContext = {
    contract,
    contractDir,
    program,
    checker: program.getTypeChecker(),
    handlers: new Map(),
  };
  for (const workflow of contract.workflows) {
    context.handlers.set(workflow.id, resolveHandler(context, workflow));
  }
  return context;
}

export function analyzeContract(contract: Contract, contractDir: string, rules: readonly Rule[] = RULES): Finding[] {
  const context = createAnalysis(contract, contractDir);
  const findings: Finding[] = [];
  for (const workflow of contract.workflows) {
    const handler = context.handlers.get(workflow.id);
    if (!handler) continue;
    findings.push(...handler.problems);
    if (handler.problems.length === 0) {
      for (const rule of rules) {
        findings.push(...rule(context, handler));
      }
    }
  }
  return sortFindings(findings);
}
