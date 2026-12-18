---
name: omega-crew
description: Defining the Lucubra crew, the durable night workflow, budgets and approvals with Omega. Use when touching src/crew.ts, src/night.ts or src/budget.ts.
---

# Omega crew and durable night

Import from `@future-agi/omega-core` (never `@omega/*`). Names below exist in Omega source as of 18 Dec 2026; PLAN T-003 confirms the published package exports them.

## Durable run

- `SqliteDurableRunStore.open(".omega/runs.sqlite")` as the store.
- `defineWorkflow` plus `AgentWorkflowRunner` for the steps (cookbook recipe 39, crash-safe workflow).
- `DurableRunController` and `DurableRunWorker({ workerId, recoverStaleAfterMs })` to run and recover.
- Nightly trigger: cookbook recipe 41 (`omega durable-task due-run`, `omega worker --run-store .omega/runs.sqlite`).
- Webhook trigger: `createGatewayWebhookRegistry` (recipe 62, signed webhook agent).

Every step must be safe to run twice: check state by idempotency key first (DESIGN section 8).

## Crew

`defineCrew` with roles Scout, Triage, Test-writer (Prober), Fixer, Verifier, Auditor, Reporter; Learner as a separate job. Each role's input and output is a Zod schema from `src/contracts.ts`.

Justifier and Refuter run as a society with `assignmentPolicy: "debate"` (recipe 47, research review society).

## Budget

```ts
const ledger = createSpendBudgetLedger({ maxRunUsd: budgetUsd });
const provider = createSpendBudgetedModelProvider(baseProvider, ledger); // confirm signature on day one
```

Add Tirion `usage` cost to the same ledger. Catch `OmegaSpendBudgetExceededError`: stop the queue, write the report, do not retry.

## Approvals

- `unannotatedTools: "ask"`.
- Annotate read tools low risk; write tools (merge, SonarQube status change) high risk.
- `PermissionController` with no grants for fail-closed paths, so those changes queue.
- Imported MCP tools default to high risk.

## Tracing

Set `OTEL_EXPORTER_OTLP_ENDPOINT` for OTLP export (recipe 57); spans follow GenAI names `invoke_agent` and `execute_tool`. Always also append to `runs/<date>.jsonl`.
