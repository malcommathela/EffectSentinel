# EffectSentinel

**Verify the business effects your event-driven systems promise.**

EffectSentinel is a CI verification tool for correctness risks in asynchronous business workflows: duplicate delivery, retries, concurrent processing, partial failures, out-of-order events, and ambiguous external outcomes.

It focuses on business-effect correctness, not merely the presence of an idempotency key.

## Initial scope

- TypeScript / Node.js handlers
- AWS SQS and Lambda event-processing semantics
- PostgreSQL-backed business state
- External effects represented through explicit, testable adapters

The core is a standalone CLI. Chainguard Checks is the first CI execution target, not a runtime dependency.

## What it does

1. Validates a versioned business-effect contract.
2. Analyses supported TypeScript code using the TypeScript Compiler API.
3. Runs deterministic scenarios against explicitly instrumented handlers and adapters.
4. Reports findings with evidence, source locations, or reproducible traces.
5. Returns stable exit codes and machine-readable output for CI.

## What it does not claim

- Exactly-once delivery or execution.
- Correctness of arbitrary external systems.
- Transparent support for arbitrary database clients or HTTP libraries.
- That an SQS message ID is a stable business-operation ID.
- That unsupported code is safe merely because no rule matched.

Unsupported or ambiguous code is reported as **unverified**, not silently treated as safe.

## Project status

Early development. The MVP boundary, contract model, static rules, scenario model, and acceptance criteria are documented in [the technical design](docs/technical-design.md).

## CLI

`validate` and `check` are implemented:

~~~sh
effect-sentinel validate effect-sentinel.yaml
effect-sentinel check --contract effect-sentinel.yaml
effect-sentinel check --contract effect-sentinel.yaml --format json
effect-sentinel check --contract effect-sentinel.yaml --format sarif
~~~

`check` runs ES001 static analysis and writes deterministic text (default), JSON (`schemaVersion: 1`), or SARIF 2.1.0 output to stdout. Exit codes: 0 = no blocking findings, 1 = blocking findings, 2 = invalid contract, unsupported invocation, or analysis error. Unverified results do not fail the build by default and are never reported as passes in the report.

## Contract (v1, implemented subset)

`effect-sentinel validate [contract]` (default `effect-sentinel.yaml`) parses YAML and rejects unknown fields, unsupported versions, duplicate workflow IDs, unresolved handler files, invalid identity property paths, and unsupported scenario names. Paths resolve relative to the contract file. Handler code is never imported or executed during validation.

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

## Scenarios

`check` also runs the scenarios declared on each workflow (`duplicate_delivery`, `provider_commit_then_timeout`) when the handler is explicitly instrumented for it: the configured handler module is loaded and called as `handler(event, deps)` with a fake provider (`deps.provider.capture({ key, operation })`), a deterministic logical clock (`deps.clock.now()`), and deterministic synthetic IDs (`deps.ids.next()`). The runner delivers synthetic SQS events whose body carries the contract's declared operation ID. Duplicate delivery uses distinct message IDs with the same operation ID; the timeout scenario makes the fake provider commit and then throw `ProviderTimeoutError` once (modelled distinctly from a pre-commit failure). Handlers that never call the provider, fail to load, or declare unimplemented scenarios (`concurrent_duplicate`, `partial_batch_failure`, `out_of_order_event`) are reported **unverified**, never passed. Results include ordered, redacted traces in text/JSON output; scenario findings carry no fabricated source locations in SARIF. No real providers, credentials, network, or PostgreSQL are involved — the fake provider models key-based deduplication only and does not prove real provider behavior.

Static rule ES001 is implemented: it traces the declared `operation_id` through supported handler shapes (bindings, destructuring, `Records` iteration, `JSON.parse(record.body)`) and flags derivation from delivery-specific SQS fields (`messageId`, `receiptHandle`, receive-count/time attributes). Custom wrappers and other untraceable derivations are reported as unverified, not safe. See `docs/technical-design.md` §7 for supported shapes and limits.

A valid example lives at `test/fixtures/valid/minimal/effect-sentinel.yaml`. Fields from the design's illustrative example that no implemented phase consumes yet (`project`, `source`, `transport`, `effects`, `guarantees`, `invariants`, `aggregate_id`) are deliberately not in v1 and are rejected as unknown fields until their phase lands.

## Development

Requires Node.js 22 or later.

Read [AGENTS.md](AGENTS.md) before making changes. The technical design defines implementation phases and acceptance criteria.

~~~sh
npm install
npm run build
npm test
npx effect-sentinel --help
~~~

## Security

Static analysis must not execute application code. Dynamic scenarios must run only in an isolated test environment with fake external providers and test credentials. Never point scenarios at production systems or real payment providers.

## CI (Chainguard Checks)

`.chainguard/ci.yaml` defines one presubmit check (`test`) that installs dependencies with `npm ci`, builds, and runs the full test suite in a fresh microVM (Node.js 22 + npm), with network egress limited to `registry.npmjs.org` and a 15-minute timeout. No services are required: the test suite uses no database or external systems. The configuration passes the official offline validator:

~~~sh
chainctl checks validate .
~~~

Running the check on Chainguard's hosted plane additionally requires a Chainguard organization linked to this repository (`chainctl develop init` plus installing the Chainguard GitHub App); until then the file is inert and local development is unaffected. See `docs/technical-design.md` §12.

## License

No license has been selected yet. Until one is added, this repository does not grant an open-source license.
