# REQUIREMENTS

Numbered requirements an agent can test. "Must" items block the submission. Each line names the check that proves it. Package versions were read from the npm registry on 18 Dec 2026; re-check with `npm view <pkg> version` before pinning.

## 1. Runtime and toolchain

| ID | Requirement | Check |
| --- | --- | --- |
| R-ENV-1 | Node 22.18.0 or newer (Omega CLI `engines`) | `node -v` |
| R-ENV-2 | Tirion installed and signed in | `tirion doctor --json` exits 0 |
| R-ENV-3 | GitHub CLI authenticated with repo scope | `gh auth status` |
| R-ENV-4 | OSV-Scanner v2 | `osv-scanner --version` |
| R-ENV-5 | vexctl | `vexctl version` |
| R-ENV-6 | Grype | `grype version` |
| R-ENV-7 | Docker for the SonarQube MCP server | `docker run --rm hello-world` |
| R-ENV-8 | Go toolchain only if installing OSV-Scanner or vexctl with `go install` | `go version` |

## 2. npm dependencies (Must unless marked)

| Package | Version seen | Purpose |
| --- | --- | --- |
| `@future-agi/omega-core` | 1.5.0 | Crews, durable runs, budgets, approvals, ground truth |
| `@future-agi/omega-memory` | 1.5.0 | Bitemporal memory, supersession, dream runs |
| `@future-agi/omega-sdk` | 1.5.0 | Agent SDK surface |
| `@future-agi/omega` | 1.5.0 | CLI (`omega`), dev dependency |
| `zod` | 4.6.7 | Contracts |
| `vitest` | 5.1.2 | Tests, dev |
| `@vitest/coverage-v8` | 5.1.2 | lcov for the coverage rung, dev |
| `@stryker-mutator/core` | 10.1.1 | Mutation rung, dev |
| `@stryker-mutator/vitest-runner` | 10.1.1 | Stryker runner, dev (peer `vitest >=2.0.0`) |
| `@cs-au-dk/jelly` | 0.13.0 | Call graph and vulnerability reachability, dev |
| `dependency-cruiser` | 18.9.1 | Import graph oracle, dev |
| `@modelcontextprotocol/sdk` | 1.32.3 | Should: MCP client for the SonarQube server |
| `sigstore` | 5.0.3 | Could: stretch anchoring only |

The website has its own `site/package.json`, and nothing in it ships with Lucubra: `three` 0.188.0, `gsap` 3.14.2 and `esbuild` 0.28.2 (dev).

Never install anything under the `@omega/` scope from npm. Those names are private workspace packages inside the Omega repo and a public package with that name would be a third party.

## 3. Functional requirements

### Intake
- **R-IN-1 (Must)** Parse `osv-scanner scan source -r <target> --format json` into `Finding[]` with Zod. Check: contract test on a saved fixture.
- **R-IN-2 (Must)** Parse SonarQube issues from `search_sonar_issues_in_projects` into `Finding[]`. Check: contract test on a saved MCP response.
- **R-IN-3 (Must)** Order the queue: CISA KEV first, then EPSS score descending, then CVSS. Check: unit test with a fixed KEV list and scores.
- **R-IN-4 (Must)** Verify the SonarQube webhook HMAC-SHA256 signature over the raw body before starting a run; reject on mismatch. Check: unit test with a known secret and body. Header name: confirm on day one (see VERIFICATION-LOG).

### Assessment
- **R-AS-1 (Must)** Fast path: a package that is dev-only in the lockfile, or absent from the production bundle, gets `component_not_present` without a model call.
- **R-AS-2 (Must)** Tracer runs Jelly with `--vulnerabilities <file>` and records reachable functions or modules as evidence.
- **R-AS-3 (Must)** Prober asks Tirion for one probe test per advisory in an isolated worktree; the test lives under `probes/<advisory-id>/`; hooks block writes elsewhere.
- **R-AS-4 (Must)** A probe counts as evidence only if Stryker shows that removing the guard or the call makes the probe's assertion change.
- **R-AS-5 (Must)** Each oracle returns a typed verdict (`reachable`, `not_reachable`, `unknown`) with an evidence reference and an oracle kind.
- **R-AS-6 (Must)** Promotion uses an Omega ground-truth contract: `quorum.minDecisiveOracles = 2`, `minDistinctKinds = 2`, `requireRefutation = true`, `freshnessMs = 86_400_000`, `insufficientDisposition = "needs_human"`.
- **R-AS-7 (Should)** Justifier and Refuter run as an Omega society with `assignmentPolicy: "debate"`.
- **R-AS-8 (Must)** Disagreement or insufficient evidence publishes `under_investigation` and adds one morning question.

### Fixing
- **R-FX-1 (Must)** Tirion is called headless with `--format result-json`, `--prompt-permission-mode fail-on-ask` and `--timeout`; exit 75 means rerun with `--resume <session_id>`.
- **R-FX-2 (Must)** The verification ladder runs all rungs in order and stops at the first failure (see [DESIGN.md](DESIGN.md) section 5).
- **R-FX-3 (Must)** Merge only with `gh api -X PUT repos/{owner}/{repo}/pulls/{n}/merge` after a green gate; never with porcelain that skips the check.
- **R-FX-4 (Must)** Changes under `auth/`, `payments/`, `migrations/` or `.github/workflows/` queue for approval and never auto-merge.

### Publishing and audit
- **R-PB-1 (Must)** OpenVEX v0.2.0 document; vexctl loads it unchanged (`vexctl merge` round trip; vexctl v0.4.4 has no `validate` command).
- **R-PB-2 (Must)** Each `not_affected` statement has `justification` or `impact_statement`, `status_notes` naming evidence ids, `timestamp` = assessment time, and is signed.
- **R-PB-3 (Must)** Each statement and receipt is an in-toto Statement v1 in a DSSE envelope, signed with Ed25519 via `node:crypto`, PAE exactly as in the DSSE protocol.
- **R-PB-4 (Must)** Envelopes are leaves of an RFC 9162 tree; signed tree heads are written after each night.
- **R-PB-5 (Must)** `lucubra verify` checks signatures, rebuilds the root, checks inclusion and consistency proofs, and checks that each `fixed` subject commit is on `main`.
- **R-PB-6 (Must)** Supersession writes a new statement and a withdrawal leaf; nothing is deleted from memory or the log.

### Durability, budget, approvals, tracing
- **R-OP-1 (Must)** One durable Omega run per night on `SqliteDurableRunStore` at `.omega/runs.sqlite`.
- **R-OP-2 (Must)** Every side effect has an idempotency key `lc:<advisory-or-finding>:<baseSha>` and checks state before acting.
- **R-OP-3 (Must)** `plug-test` kills the worker with SIGKILL mid-Tirion and the next start completes without duplicates.
- **R-OP-4 (Must)** Spend ledger with `maxRunUsd`; Tirion `usage` from `result-json` is added; `OmegaSpendBudgetExceededError` is not retried.
- **R-OP-5 (Must)** Write tools are annotated with risk; `unannotatedTools: "ask"`.
- **R-OP-6 (Should)** OTLP traces using GenAI span names (`invoke_agent`, `execute_tool`) when `OTEL_EXPORTER_OTLP_ENDPOINT` is set; JSONL run log in `runs/` always.

### Report
- **R-RP-1 (Must)** `lucubra report` writes `report/<date>.md` and an HTML page with the sections in PRD F15.
- **R-RP-2 (Must)** Every claim in the report links to a statement id and its log leaf.

## 4. Non-functional

| ID | Requirement |
| --- | --- |
| R-NF-1 | No secrets in the repo, the evidence log or Tirion's sandbox environment. Signing key lives outside the repo. |
| R-NF-2 | `npm ci --ignore-scripts` in every verification worktree. |
| R-NF-3 | Tests for `audit/` use fixed vectors only, never a live key. |
| R-NF-4 | SonarQube gate green on `main` at submission. |
| R-NF-5 | README lists every AI tool used, how to run, and each agent's role. |
| R-NF-6 | No em dashes in docs or code comments (house style). |

## 5. Hackathon submission checklist

- [ ] Public GitHub repo started during the event, README per R-NF-5
- [ ] SonarQube Cloud project link, gate passing on `main`
- [ ] Run log showing 6 or more hours unattended in a row
- [x] Demo video of 3 minutes or less: Tirion building, agents at work, pull-the-plug test
- [ ] Feedback form submitted
- [ ] Social posts on X and LinkedIn tagging Sonar, Future AGI and WeMakeDevs (only for the social prize)
- [ ] Omega repo starred from the registered account (bonus draw)
- [ ] All team members registered, team of four or fewer
