# EffectSentinel — Technical Design

**Status:** MVP design  
**Repository:** malcommathela/EffectSentinel  
**Initial implementation:** TypeScript / Node.js  
**First CI target:** Chainguard Checks

## 1. Problem

Event-driven business workflows are vulnerable to duplicate delivery, concurrent processing, lost acknowledgements, ambiguous provider outcomes, partial batch failures, out-of-order events, and retries using different delivery IDs for the same logical operation. These failures can create duplicate charges, duplicate fulfilment, inventory errors, invalid state transitions, or lost operations.

The question is not simply whether a handler has an idempotency key. It is whether the implementation satisfies the business-effect guarantees the team declared under the delivery and failure conditions it actually faces.

## 2. Product promise and limits

EffectSentinel validates declared guarantees against a bounded set of supported code patterns and deterministic test scenarios.

It must state which guarantee is checked, document assumptions, attach evidence to actionable findings, reproduce scenario failures, and distinguish detected violations from unsupported behavior.

It must not claim exactly-once delivery/execution, correctness of arbitrary providers, proof of arbitrary application behavior, or safety merely because no supported rule matched.

This is a contract-driven verifier, not a formal proof system for arbitrary distributed programs.

## 3. MVP boundary

| Area | MVP |
|---|---|
| Language/runtime | TypeScript / Node.js |
| Transport | AWS SQS events handled by Lambda-style handlers |
| State store | PostgreSQL |
| External effects | Explicit provider adapters controlled by scenario runner |
| Analysis | TypeScript AST and type checker |
| Contract | Versioned YAML |
| Output | Text, JSON, SARIF |
| CI | Standalone CLI; Chainguard Checks |

Out of scope: other languages, Kafka, RabbitMQ, Redis, DynamoDB, other SQL databases, hosted dashboards, runtime agents, production traffic inspection, AI enforcement, automatic fixes, and arbitrary provider verification.

Do not expand this boundary until the first end-to-end workflow and acceptance suite work.

## 4. Core concepts

### Business operation identity

A business operation ID identifies the logical effect, such as a persisted payment-operation UUID. It is not necessarily an SQS message ID, Lambda request ID, delivery attempt, or timestamp generated during handling. Different transport messages can represent the same business operation.

### Delivery identity

A transport delivery ID identifies one delivery. It is useful for transport diagnostics and partial batch responses, but must not be assumed to be the business operation identity.

### Effect

A business-relevant mutation or external action, such as capturing a payment, reserving inventory, creating a shipment, or marking an order fulfilled.

### Ambiguous outcome

A timeout or lost response does not prove that a remote operation failed. Safe recovery needs a stable provider idempotency key, a query/reconciliation mechanism, or another explicitly declared strategy.

### Evidence status

- **Detected:** supported analysis or scenario demonstrates a contract violation.
- **Unverified:** implementation uses unsupported/ambiguous behavior or evidence is insufficient.
- **Passed:** configured checks were evaluated and passed. This is not a global correctness proof.

## 5. Architecture

Keep one package with internal modules. Do not create a monorepo.

~~~text
src/
  cli/          argument parsing, commands, exit codes
  contract/     YAML parsing, validation, normalized types
  analysis/     TypeScript program, AST/type helpers, rules
  scenarios/    deterministic runner, fault model, adapters, traces
  reporting/    finding model, text/JSON/SARIF serializers
  core/         orchestration and shared types
test/
  contract/
  analysis/
  scenarios/
  fixtures/
examples/
  sqs-postgres/
~~~

This is an intended boundary, not a requirement to create empty directories. Add files only when implementing behavior.

### Execution flow

1. CLI resolves contract and source paths.
2. Contract parser loads YAML and validates version, fields, and references.
3. Static analysis builds a TypeScript Program and TypeChecker.
4. Rules inspect supported constructs and emit evidence-backed findings.
5. Scenario runner loads only explicitly configured scenario modules and test adapters.
6. Core aggregates findings and traces.
7. Reporter writes text, JSON, or SARIF.
8. CLI returns a stable exit code.

Static analysis must never import or execute target application modules. Dynamic scenarios are explicit and isolated.

## 6. Contract format

Use one project-level YAML file, initially named effect-sentinel.yaml. The schema is versioned, intentionally small, and strict: unknown keys and invalid references are errors.

### Illustrative contract

This example communicates the intended model; it is not a frozen schema or a claim that all fields are implemented immediately.

~~~yaml
version: 1

project:
  name: orders

source:
  tsconfig: ./tsconfig.json
  include:
    - src/handlers/**/*.ts

workflows:
  - id: capture-order-payment
    handler: src/handlers/capture-payment.ts:handler
    transport:
      type: aws-sqs
      delivery: at-least-once
      batch: true

    identity:
      operation_id: event.data.paymentOperationId
      aggregate_id: event.data.orderId

    effects:
      - id: capture-payment
        kind: external
        adapter: paymentProvider.capture
        operation_id: identity.operation_id
        guarantees:
          duplicate_suppression: required
          ambiguous_outcome: reconcile-or-retry-with-same-key

      - id: mark-payment-captured
        kind: database
        adapter: database
        guarantees:
          state_precondition: required

    invariants:
      - id: one-capture-per-operation
        type: at_most_one_effect
        effect: capture-payment
        key: identity.operation_id

      - id: only-valid-payment-transition
        type: allowed_transition
        aggregate: identity.aggregate_id
        from: [pending]
        to: [captured]

    scenarios:
      - duplicate_delivery
      - concurrent_duplicate
      - provider_commit_then_timeout
      - partial_batch_failure
~~~

### Contract requirements

- Version is mandatory.
- Workflow/effect IDs are unique in scope.
- Handler and adapter references resolve.
- Identity expressions are explicit and stable for the logical operation.
- A delivery ID is not accepted as a business operation ID unless explicitly declared and justified.
- Guarantees are requirements, not inferred facts.
- Unknown guarantee/scenario types fail validation.
- Contracts contain no credentials or production endpoints.
- Do not create a general expression language in v1. Start with a narrow documented property-path syntax.

Derive the final schema from implemented capabilities and tests. Do not implement illustrative fields before the corresponding analysis/scenario exists.

### Implemented v1 schema (Phase 1)

The illustrative example above is **not** the v1 schema. Phase 1 implements only the subset the first static rule (ES001) consumes, plus scenario names, which validation can check without a runner:

~~~yaml
version: 1
source:
  tsconfig: tsconfig.json
workflows:
  - id: capture-order-payment
    handler: src/handlers/capture-payment.ts:handler
    identity:
      operation_id: event.data.paymentOperationId
    scenarios:
      - duplicate_delivery
~~~

- `source.tsconfig` is optional (default `tsconfig.json`, resolved relative to the contract file; an explicitly configured file must exist). Phase 2 builds the TypeScript Program from it. Unresolved handler exports and unsupported handler shapes produce `ES000` unverified findings rather than passes.

- `version` is required and must be the integer `1`.
- `workflows` is a required non-empty array. Each workflow requires a unique `id`, a `handler` reference in `<path>:<exportName>` form, and `identity.operation_id`, a narrow dot-separated property path of identifiers (no expressions, brackets, or calls). `scenarios` is optional, defaults to empty, and each entry must be one of `duplicate_delivery`, `concurrent_duplicate`, `provider_commit_then_timeout`, `partial_batch_failure`, `out_of_order_event`, without duplicates.
- Handler paths resolve relative to the contract file. Validation checks that the handler file exists; resolving the named export belongs to Phase 2 static analysis. Handler code is never imported or executed during validation.
- Unknown fields at any level are errors, so the deferred illustrative fields (`project`, `source`, `transport`, `effects`, `guarantees`, `invariants`, `identity.aggregate_id`) are rejected rather than ignored until the phase that consumes them lands. Guarantee and adapter semantics are likewise deferred to the rules that evaluate them.
- Diagnostics carry the contract path, line/column where the YAML parser exposes a node range, and a YAML field path (for example `workflows[0].identity.operation_id`). Invalid contracts exit with code 2.
- Normalized contracts preserve document order, resolve handler files to contract-relative POSIX paths, and expose `operation_id` as `operationId`; identical input produces identical output.

## 7. Static analysis

Use the TypeScript Compiler API. Build a Program, resolve symbols and types where possible, and inspect AST nodes. Regex must not be the basis of correctness rules.

Every rule needs a stable ID, title, explanation, severity, confidence, supported-pattern description, evidence/source location, and safe/vulnerable fixtures.

### Initial rule candidates

Ship a rule only after its supported patterns and false-positive boundaries are documented and fixture-tested.

| Rule | Intent | Limitation |
|---|---|---|
| ES001 — Unstable operation identity | Detect a declared business key sourced from a delivery/attempt-specific value when the contract requires a stable logical identity. | Require a contract mapping and supported expression; do not guess business meaning from variable names. Implemented (Phase 2): traces the declared `operation_id` path and known unstable SQS fields (`messageId`, `receiptHandle`, `attributes.ApproximateReceiveCount`, `attributes.ApproximateFirstReceiveTime`) through local bindings, destructuring, `for...of`/`forEach`/`map` over `Records`, numeric/string indexing, and `JSON.parse(record.body)`. A binding used only in `console.*` calls is not treated as identity derivation. Untraceable derivations (custom calls taking event-derived arguments, computed property access, composite values) and handlers that never read the declared path are `unverified`, never passed. If both the declared path and an unstable field are read, the result is `unverified` (ambiguous which value is the identity). ES001 does not prove global idempotency or that a safe-looking derivation is used correctly downstream. |
| ES002 — Missing declared idempotency boundary | Detect a supported external-effect call missing the contract-required stable key or recognized provider adapter boundary. | Custom wrappers are unverified. Do not claim provider-side deduplication works. |
| ES003 — Non-atomic database deduplication | Detect supported dedupe and state mutation patterns not enclosed in the required PostgreSQL transaction/atomic operation. | Static analysis cannot prove all runtime transaction semantics. Keep supported patterns narrow. |
| ES004 — SQS batch failure contract mismatch | Detect supported Lambda SQS batch handlers whose failure response violates declared per-record retry semantics. | Analyse only documented handler shapes and configured partial-batch behavior. |

Do not ship generic static rules for “external effect before durable intent”, “blind retry after timeout”, unsafe concurrency, or state transitions based on names alone. Those require precise modelling or controlled scenarios.

### Static analysis behavior

- Unknown wrappers are not silently assumed safe.
- Emit unverified only when unsupported behavior affects a declared guarantee.
- Avoid duplicate findings for one root cause.
- Include exact file, line, and column.
- Sort findings deterministically by file, position, rule ID, and stable key.

## 8. Deterministic scenario verification

Dynamic verification is explicit and adapter-driven. Do not claim to inject faults into arbitrary production SDK calls.

### Runner model

The runner receives a configured handler entry point, synthetic SQS event, deterministic clock/ID providers, controlled PostgreSQL test database, fake/instrumented provider adapter, and scenario definition.

The application wires its handler to supplied adapters. The runner controls delivery order, concurrency, provider responses, and failure points.

### Initial scenarios

| Scenario | Controlled condition | Invariant |
|---|---|---|
| Duplicate delivery | Invoke the same logical event more than once. | No duplicate business effect for the operation ID. |
| Concurrent duplicate | Run two invocations concurrently for one operation. | At most one authorized effect; database state remains valid. |
| Provider commit then timeout | Fake provider commits, then returns a timeout. | Recovery does not create a second logical effect; it reconciles or retries with the same provider key. |
| Partial batch failure | One record fails while others succeed. | Handler reports only records that should be retried. |
| Out-of-order event | Deliver older/newer aggregate events in adversarial order. | State does not regress or violate declared transitions. |

### Determinism and isolation

- No sleep-based synchronization; use barriers, promises, and controlled scheduler points.
- Fixed clocks and deterministic IDs.
- Isolated PostgreSQL database/schema per run.
- Fake provider adapters; no real provider credentials or network calls.
- Reset state between scenarios.
- Record ordered events, adapter calls, database observations, and injected faults.
- Failed scenarios print a reproducible trace.
- Same inputs produce the same finding and trace ordering.
- Redact payloads and secrets by default.

The first release needs a small example integration demonstrating adapter seams, not a universal instrumentation framework. If an application cannot expose the required seams, report the scenario as unverified.

### Implemented scenario runner (Phase 4)

`check` runs declared scenarios after static analysis. Only the explicitly configured handler module is loaded (never during `validate` or static analysis), and it is invoked as `handler(event, deps)` where `deps` provides a fake key-deduplicating provider (`capture({ key, operation })`), a logical tick clock, and sequential synthetic IDs — no wall-clock time, randomness, sleeps, network, or credentials. Synthetic events carry the contract's declared operation ID in both the event shape at the declared path and the parsed `Records[0].body`; duplicate delivery varies only the delivery-specific fields.

- `duplicate_delivery` (`SC001`): two deliveries of one logical operation must produce one distinct provider key.
- `provider_commit_then_timeout` (`SC002`): the fake provider commits the first capture and then throws once; recovery must reuse the same key (retry/reconcile), producing one distinct key. This fault is modelled distinctly from a pre-commit provider failure, which the fake does not inject.
- Declared but unimplemented scenarios (`concurrent_duplicate`, `partial_batch_failure`, `out_of_order_event`), handlers that cannot be loaded, and handlers that never call the provider are `unverified`. Traces are ordered (`seq`/`tick`) and redacted; scenario findings have no source location. PostgreSQL adapters are not yet implemented: no scenario currently requires a database, so none is added. The fake provider models deduplication by key only; results do not prove real provider behavior.

## 9. Finding and report model

A finding has a stable machine-readable shape:

~~~json
{
  "schemaVersion": 1,
  "ruleId": "ES002",
  "severity": "error",
  "status": "detected",
  "confidence": "high",
  "title": "External effect is missing the declared operation key",
  "message": "The payment operation does not pass the contract's stable operation ID to the supported provider adapter.",
  "workflow": "capture-order-payment",
  "effect": "capture-payment",
  "location": {
    "file": "src/handlers/capture-payment.ts",
    "line": 42,
    "column": 5
  },
  "evidence": [
    "Contract requires identity.operation_id for capture-payment.",
    "The resolved adapter call has no operation ID argument."
  ],
  "remediation": "Pass the stable payment operation ID through the configured adapter."
}
~~~

The report includes schema/tool/contract versions, target revision if available, summary counts, findings, scenario traces, and skipped/unverified scenarios.

Never include secrets, raw environment variables, full event payloads, or sensitive provider responses in traces.

### Formats

- Text: readable local and CI output.
- JSON: stable documented schema.
- SARIF: static source findings; include scenario findings only when a real source location exists. Never invent a location for runtime-only failures.

## 10. CLI contract

Intended commands:

~~~sh
effect-sentinel validate [contract]
effect-sentinel check --contract effect-sentinel.yaml
effect-sentinel check --contract effect-sentinel.yaml --format json
effect-sentinel check --contract effect-sentinel.yaml --format sarif
~~~

Potential options: format text/json/sarif, static-only, scenarios, strict. Do not add options until they have working semantics and tests.

`validate [contract]` is implemented (Phase 1) with the v1 schema above. `check [--contract <path>] [--format <text|json|sarif>]` is implemented (Phase 3): it runs the registered static rules, writes deterministic text/JSON/SARIF to stdout, and returns 1 when a blocking (`detected`) finding exists, 0 otherwise, and 2 for invalid contracts, unsupported invocations, or analysis errors. Report output contains no timestamps or environment data, and serializer output redacts secret-shaped values (`password=`, `token:`, `Bearer ...`, etc.) by default. SARIF includes only `detected`/`unverified` results; runtime-only findings (future scenario results) carry no fabricated source location.

### Exit codes

- 0: valid contract and no configured blocking finding.
- 1: one or more configured blocking findings.
- 2: invalid configuration, unsupported invocation, or analysis execution error.

Warnings and unverified results do not fail by default. Strict mode may fail on unverified checks only when explicitly enabled. A crash must never be reported as a pass.

## 11. Dependencies and implementation choices

Keep one npm package.

Expected runtime dependencies:
- TypeScript for compiler API analysis.
- A maintained YAML parser.

Prefer Node built-ins for CLI parsing, filesystem/process handling, and tests; use node:test and node:assert. Enable TypeScript strict mode and commit the lockfile.

Do not add a CLI framework, ORM, schema framework, workflow engine, telemetry SDK, or AI SDK solely for convenience. Add dependencies only for a demonstrated need and after considering maintenance/security costs.

Select the minimum supported Node version and exact dependency versions during scaffolding, based on supported Node LTS and Chainguard package availability.

## 12. CI and Chainguard Checks

The CLI must work locally without a Chainguard account. Chainguard Checks is the first CI environment used to demonstrate the project.

Integration facts:
- Configuration is .chainguard/ci.yaml using Chainguard's own schema, not GitHub Actions YAML.
- Each check runs in a fresh microVM.
- No network access is available unless explicitly allowed.
- Required packages and services must be declared.
- chainctl checks validate . validates configuration before it is pushed.

Implementation sequence:
1. Make local install, build, type-check, tests, and CLI smoke tests work.
2. Inspect current Chainguard package names and PostgreSQL service examples.
3. Add the smallest valid .chainguard/ci.yaml that runs actual repository checks.
4. Validate it with chainctl checks validate ..
5. Run it in Chainguard Checks and retain the result as evidence.
6. Add PostgreSQL scenarios only after service startup/readiness is tested there.

Do not add speculative CI configuration before commands, packages, and services are verified. Do not enable broad network egress. Pin external images by digest if needed.

### Implemented configuration (Phase 5)

`.chainguard/ci.yaml` is implemented per the official Chainguard Checks configuration reference (docs.chainguard.dev/docs/chainguard/checks/configuration, including its Node.js example): `version: 1`, `environment.packages: [nodejs-22, npm]`, and a single `test` check whose steps run `npm ci`, `npm run build`, and `npm test` in one VM, with `network.egress: [registry.npmjs.org]` and a 15-minute timeout. No services are declared because the implemented test suite needs no database or external system. The file passes the official validator: `chainctl checks validate .` prints `ok: the document lowers` (chainctl downloaded from dl.enforce.dev; validation is offline and needs no account).

Not yet done — external blocker: executing the check on Chainguard's hosted plane requires an interactive `chainctl develop init` sign-in that creates/links a Chainguard organization and installs the Chainguard GitHub App on this repository. In the non-interactive environment where this was implemented there is no Chainguard session (`chainctl auth status` reports no credentials, and `chainctl checks run` fails with the same error), so no hosted run was executed and no result is claimed. Until the account is linked the configuration is inert; local `npm ci`/`npm run build`/`npm test` remain the working quality gates. Once linked, run `chainctl checks run . --watch` (advisory, committed tree) or push a PR to trigger the presubmit gate.

## 13. Implementation plan

Work in small, independently testable increments. Do not implement later phases as placeholders.

### Phase 0 — Repository baseline

- Confirm empty repository and establish minimum package layout.
- Add package metadata, strict TypeScript configuration, test command, formatter/linter only if needed, and lockfile.
- Add minimal CLI help/version.
- Add CI smoke test.
- Document supported Node version and local development commands.

Done when clean install, build, tests, and CLI smoke test pass from a fresh checkout.

### Phase 1 — Contract parser and validator

- Implement v1 types and safe YAML parsing.
- Validate structure, unknown keys, duplicate IDs, scenario names, handler references, and identity syntax.
- Add valid/invalid fixtures.
- Implement validate command and stable error locations.

Done when malformed/unsupported contracts fail actionably and valid examples normalize deterministically.

### Phase 2 — Static analysis foundation

- Build TypeScript Program from configured tsconfig.
- Resolve handler symbols and source locations.
- Implement shared AST/type helpers.
- Implement ES001 first.
- Add safe/vulnerable fixtures for each supported syntax.
- Add unsupported-pattern tests.

Done when findings are deterministic, source-located, fixture-tested, and unknown abstractions are not incorrectly marked safe.

### Phase 3 — Finding model and reports

- Define versioned finding/report schema.
- Implement text and JSON; then SARIF for source findings.
- Add stable ordering, redaction, and exit codes.

Done when output is schema-tested, repeatable, and exit codes match the contract.

### Phase 4 — Scenario runner

- Define explicit handler and adapter interfaces.
- Implement deterministic SQS event construction and fake provider.
- Implement duplicate-delivery and provider-commit-then-timeout first.
- Add controlled PostgreSQL integration fixture.
- Add concurrency, partial-batch, and out-of-order scenarios as instrumentation is ready.
- Emit reproducible traces.

Done when each scenario has a safe fixture, vulnerable fixture, deterministic trace, and no external network dependency.

### Phase 5 — CI integration and release candidate

- Add and validate Chainguard Checks configuration.
- Run quality gates in a fresh CI environment.
- Test CLI packaging/invocation from a clean consumer fixture.
- Document supported patterns, limitations, and sample output.
- Tag a release only after acceptance criteria pass.

Done when reference fixtures, CI, package installation, and limitations are verified.

## 14. Acceptance criteria

These criteria apply to the controlled reference fixture suite, not arbitrary third-party applications:

1. Every vulnerable fixture for a shipped rule is detected.
2. No safe reference fixture is incorrectly blocked.
3. Identical inputs produce identical findings and trace order.
4. Static findings include correct file, line, and column.
5. Scenario failures include reproducible traces.
6. Static analysis never executes target code.
7. Tests require no production credentials or external provider calls.
8. CLI returns documented exit codes.
9. JSON and SARIF are parseable and schema-tested.
10. A crash, skipped analysis, or unsupported pattern is never reported as a pass.

Performance target after a representative fixture exists: static analysis under 30 seconds for that reference application on a standard developer machine, excluding dependency installation and database startup. This is a measured target, not a correctness guarantee.

## 15. Risks and mitigations

| Risk | Mitigation |
|---|---|
| False positives | Narrow rules, type-aware analysis, safe fixtures, confidence/status distinctions. |
| False negatives | Document supported patterns; unknown abstractions are unverified. |
| Misleading exactly-once claims | Verify specific invariants under declared assumptions. |
| Unrealistic dynamic tests | Explicit adapters and documented test boundary. |
| Flaky fault tests | Controlled barriers and deterministic fault injection. |
| Opaque external provider behavior | Fake known commit/timeout semantics; do not claim to prove production provider correctness. |
| CI network restrictions | Validate package/service availability and keep analysis offline after setup. |
| Premature scope expansion | Stay with TypeScript + SQS/Lambda + PostgreSQL until MVP criteria pass. |

## 16. Decisions to revisit only with evidence

- Supporting another Node.js major.
- Supporting additional PostgreSQL client libraries.
- Expanding contract expressions beyond property paths.
- Adding a separate scenario plugin API.
- Supporting another queue/database.

Do not pre-build extension points for hypothetical integrations.
