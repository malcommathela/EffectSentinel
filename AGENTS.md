# Repository instructions

## Product goal

Build EffectSentinel: a trustworthy CI verifier for declared business-effect guarantees in TypeScript event-driven systems. Initial support is TypeScript/Node.js, AWS SQS + Lambda semantics, and PostgreSQL.

Every feature must help define a guarantee, detect a supported violation, reproduce a failure, explain evidence, or enforce a result in CI. Otherwise, it is out of scope.

## Engineering constraints

- Read docs/technical-design.md before implementation.
- Keep the first release a single TypeScript package and standalone CLI. No monorepo or package splitting without demonstrated need.
- Use the TypeScript Compiler API for AST and type-aware analysis. Do not build correctness rules around regular expressions.
- Prefer Node.js built-ins and node:test. Runtime dependencies should initially be limited to TypeScript and a maintained YAML parser.
- Do not add a CLI framework, schema framework, ORM, workflow engine, AI SDK, telemetry SDK, or hosted service without a concrete requirement.
- Static analysis must never import or execute target application code.
- Dynamic testing requires explicit handler/adapter instrumentation. Do not monkey-patch arbitrary SDKs or claim transparent support for uninstrumented code.
- Never use production credentials, real payment providers, or production endpoints in tests.
- Use deterministic clocks, IDs, seeded inputs, controlled fault injection, and explicit concurrency barriers. No sleep-based assertions.
- Findings require rule ID, severity, confidence, message, and evidence. Static findings need source locations; scenario findings need reproducible traces.
- Distinguish detected, unverified, and passed. Unknown patterns must not silently be treated as safe.
- Never claim exactly-once execution. State which invariant was checked and under which assumptions.
- Add regression tests to the existing suite for every bug and rule.
- Keep public interfaces versioned and documented.

## Scope exclusions

Do not add AI pass/fail decisions, a hosted dashboard/control plane, additional languages/queues/databases/cloud providers, production runtime agents, automatic source rewriting, speculative regex rules, or unrelated demo UI to the MVP.

A scope expansion requires a concrete user problem, a testable acceptance criterion, and a reason the current design cannot solve it.

## Quality gates

Before a change is complete:
1. Run formatting, lint/type checks, and the full test suite.
2. Add safe and vulnerable fixtures for new static rules.
3. Verify deterministic output across repeated runs.
4. Verify CLI exit codes and JSON/SARIF validity where applicable.
5. Confirm tests require no production credentials or external provider calls.
6. Update the design only when an actual decision changes.

Prefer small, reviewable commits. Never claim a test passed unless it was run.
