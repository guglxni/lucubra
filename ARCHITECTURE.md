# ARCHITECTURE

How the pieces fit. For data shapes and algorithms see [DESIGN.md](DESIGN.md); for the maths see [docs/math/](docs/math/README.md).

## 1. System context

```mermaid
flowchart LR
  subgraph Sources
    OSV[OSV.dev via osv-scanner]
    KEV[CISA KEV feed]
    EPSS[FIRST EPSS scores]
    SQ[SonarQube Cloud]
  end
  subgraph Lucubra
    OMEGA[Omega durable run]
    TIRION[Tirion headless agents]
    LOG[(Evidence log\nRFC 9162 + DSSE)]
    MEM[(Omega bitemporal memory)]
  end
  GH[GitHub repo\ntarget app]
  GRYPE[Grype / any OpenVEX reader]
  HUMAN[Security lead\nmorning report]

  SQ -- webhook HMAC --> OMEGA
  OSV --> OMEGA
  KEV --> OMEGA
  EPSS --> OMEGA
  OMEGA -- one bounded job --> TIRION
  TIRION -- branch, PR --> GH
  GH -- PR analysis --> SQ
  SQ -- gate, taint --> OMEGA
  OMEGA --> MEM
  OMEGA --> LOG
  LOG -- OpenVEX feed --> GRYPE
  OMEGA -- report, questions --> HUMAN
  HUMAN -- approvals --> OMEGA
  OMEGA -- issue status via MCP --> SQ
```

## 2. The night as a state machine

```mermaid
stateDiagram-v2
  [*] --> Wake
  Wake --> Intake: schedule or verified webhook
  Intake --> Queue: Findings parsed, KEV then EPSS
  Queue --> FastPath
  FastPath --> Publish: dev-only or unbundled
  FastPath --> Assess: shipped
  Assess --> Promote: oracles reported
  Promote --> Publish: durable, not_affected
  Promote --> Fix: durable, affected, fix exists
  Promote --> Mitigate: durable, affected, no fix
  Promote --> Investigate: quorum not met
  Fix --> Publish: ladder green, gate green, merged (fixed)
  Fix --> Investigate: ladder failed (refused receipt)
  Mitigate --> Approval
  Approval --> Publish: approved (affected + action_statement)
  Investigate --> Publish: under_investigation + morning question
  Publish --> Reprove: next advisory
  Reprove --> Queue: stale or code changed
  Publish --> Report: queue empty or budget spent
  Report --> [*]
```

Every arrow is a durable step with an idempotency key. A crash anywhere resumes at the last committed step.

## 3. Components

| Component | Runs where | Responsibility | Built on |
| --- | --- | --- | --- |
| `bin/lucubra.ts` | host | CLI: `night`, `verify`, `plug-test`, `report`, `calibrate` | Node 22.18+ |
| `src/night.ts` | Omega worker | Defines the durable workflow and steps | `defineWorkflow`, `DurableRunController`, `SqliteDurableRunStore` |
| `src/crew.ts` | Omega | Declares the crew roles and contracts | `defineCrew`, Zod |
| `src/scout/` | Omega step | OSV and SonarQube intake | `osv-scanner`, SonarQube MCP server |
| `src/triage/` | Omega step | Ranking, fast path, policy, idempotency keys | KEV JSON, EPSS CSV |
| `src/probe/` | Tirion via Omega supervisor | Probe tests in isolated worktrees | Tirion headless, `.tirion/agents/prober.md`, hooks |
| `src/oracle/` | Omega step | Tracer (Jelly, dependency-cruiser), probe runner, SonarQube taint, Refuter | Jelly, Vitest, MCP |
| `src/vex/` | Omega step | Ground-truth contract, promotion, OpenVEX writer, supersession | `createGroundTruthContract`, `decidePromotion`, `vexctl` |
| `src/fixer/` | Tirion via Omega supervisor | Upgrade, repair, guard | Tirion headless, git worktrees |
| `src/verify/` | Omega step | Verification ladder | Vitest, Stryker, `gh api`, SonarQube gate |
| `src/audit/` | Omega step | in-toto statements, DSSE, Merkle tree, signed tree heads | `node:crypto` |
| `src/learn/` | Omega job | Signals and lessons | Omega memory dream run |
| `src/report/` | Omega step | Morning page | Markdown and static HTML |
| `src/budget.ts` | Omega | Spend ledger | `createSpendBudgetLedger` |

## 4. Trust boundaries

```mermaid
flowchart TB
  subgraph Host["Host (trusted)"]
    KEY[Ed25519 private key\noutside repo]
    WORKER[Omega worker]
  end
  subgraph Sandbox["Tirion sandbox (untrusted output)"]
    WT[git worktree\nnpm ci --ignore-scripts]
    HOOK[PreToolUse hooks\nguard-paths.sh]
  end
  subgraph External["External (untrusted input)"]
    ADV[Advisory text, PoC code]
    PRTXT[PR comments]
  end
  ADV --> WORKER
  WORKER -- task file only --> WT
  HOOK -. blocks writes outside probes/ and oracle files .-> WT
  WT -- diff + result-json --> WORKER
  WORKER -- signs --> KEY
```

Rules that follow from the boundaries:
- Advisory text and PoC code are data. They are summarised into a task file; they are never executed on the host.
- Tirion never sees the signing key, the SonarQube token or the GitHub token with merge rights. The worker holds them.
- Tirion output is checked by independent oracles before anything is published. A Tirion claim alone never promotes.

## 5. Data stores

| Store | Location | Contents | Mutability |
| --- | --- | --- | --- |
| Run store | `.omega/runs.sqlite` | Durable run state, steps, retries | Omega managed |
| Memory | `.omega/memory.json` (or SQLite) | Bitemporal statements, lessons, receipts | Append with supersession |
| Evidence log | `evidence` branch: `evidence/leaves/NNNNNN.dsse.json`, `evidence/sth/NNNNNN.json` | Signed statements, receipts, withdrawals, tree heads | Append-only |
| VEX feed | `vex/lucubra.openvex.json` on `main` and as a release asset | Current statements | Regenerated from memory each night |
| Run log | `runs/<date>.jsonl` | Every step, tool call, cost | Append-only |
| Reports | `report/<date>.md`, `report/<date>.html` | Morning page | One per night |

## 6. Sequence: one advisory end to end

```mermaid
sequenceDiagram
  participant W as Omega worker
  participant T as Tirion (Prober)
  participant J as Jelly
  participant S as SonarQube
  participant R as Tirion (Refuter)
  participant M as Omega memory
  participant L as Evidence log
  W->>W: key lc:GHSA-35jh-r3h4-6jhm:<baseSha>
  W->>J: jelly --vulnerabilities vulns.json src/
  J-->>W: template() not reachable
  W->>T: tirion -p @task.md --format result-json --prompt-permission-mode fail-on-ask
  T-->>W: probes/GHSA-35jh/probe.test.ts, session_id
  W->>W: run probe; Stryker removes call; assertion flips
  W->>S: taint issues for lodash sinks
  S-->>W: none
  W->>R: try to refute "not in execute path"
  R-->>W: refutation failed
  W->>M: receipt, decidePromotion -> durable
  W->>L: DSSE(in-toto(OpenVEX statement)) leaf + STH
  W->>W: vexctl validate --strict
```

## 7. Deployment for the hackathon

One laptop or one small VM runs the Omega worker overnight. GitHub Actions runs the SonarQube scan on every push and PR. The worker reaches GitHub through `gh`, SonarQube through the MCP server in Docker, and Tirion through its CLI. Nothing else is hosted. The morning report is a static page committed to the repo (GitHub Pages optional).
