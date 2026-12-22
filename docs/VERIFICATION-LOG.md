# VERIFICATION LOG

Every fact the code depends on, where it was checked, and when. Agents: if you find one wrong, correct it here with the source and date in the same commit as the code fix. Items under "Open checks" are not confirmed; code that depends on them must fail loudly if the assumption is wrong.

## Checked on 18 Dec 2026

### Packages (npm registry, `npm view <pkg> version`)

| Package | Version | Note |
| --- | --- | --- |
| `@future-agi/omega-core` | 1.5.0 | |
| `@future-agi/omega-sdk` | 1.5.0 | |
| `@future-agi/omega-memory` | 1.5.0 | |
| `@future-agi/omega` | 1.5.0 | CLI, bin `omega`, engines node >=22.18.0 |
| `@future-agi/omega-cli` | not found | Use `@future-agi/omega` for the CLI |
| `@cs-au-dk/jelly` | 0.13.0 | |
| `dependency-cruiser` | 18.9.1 | |
| `@stryker-mutator/core` | 10.1.1 | |
| `@stryker-mutator/vitest-runner` | 10.1.1 | peer `vitest >=2.0.0` |
| `vitest`, `@vitest/coverage-v8` | 5.1.2 | |
| `zod` | 4.6.7 | |
| `@modelcontextprotocol/sdk` | 1.32.3 | |
| `sigstore` / `@sigstore/sign` | 5.0.3 / 5.1.3 | stretch |
| `lodash` | 4.18.1 latest | demo pins 4.17.20 |

### Project name

`lucubra`: 21 GitHub repos have it in their name (most stars on any of them: 3), none in security or dev tooling; `lucubra` and `lucubra-target` are free on npm. Checked with `gh api search/repositories -f q='lucubra in:name'` and `npm view`.

### Repositories

Metadata for 35 repos in [REPOS.md](REPOS.md), from `gh api search/repositories` and `git ls-remote`.

### Advisories (osv.dev)

| ID | Alias | Affected | Fixed | Note |
| --- | --- | --- | --- | --- |
| GHSA-35jh-r3h4-6jhm | CVE-2021-23337 | npm `lodash` from 0 | 4.17.21 | Command injection via `template`; also `lodash-es` |
| GHSA-r5fr-rjxr-66jc | CVE-2026-4800 | npm `lodash` 4.0.0 | 4.18.0 | Code injection via `_.template` `options.imports` key names; bypass of the earlier fix; CWE-94; published 1 Apr 2026 |

### Tool behaviour (from each tool's own docs or source)

| Fact | Source |
| --- | --- |
| Tirion headless flags `-p`, `--cd`, `--access`, `--mode ask`, `--timeout`, `--format result-json\|jsonl`, `--prompt-permission-mode fail-on-ask`, `--allow-network`, `--resume`; exit codes 0, 1, 2, 3, 75, 130, 143 | tirioncode.com docs, automation page |
| Tirion result-json fields `final_text`, `outcome`, `session_id`, `usage` | same |
| Tirion hooks: `.tirion/hooks.json` needs per-person approval (`/hooks trust`); exit 0 run, 2 block with stderr reason; `onFailure: "block"` | tirioncode.com docs, hooks page |
| Tirion reads `AGENTS.md` (root and subfolders), `CLAUDE.md` only as fallback; budget 32768 bytes | tirioncode.com docs, instructions page |
| Tirion skills at `.agents/skills/<name>/SKILL.md` with `name` and `description` frontmatter; `/skill <name>` | tirioncode.com docs, skills page |
| Tirion installer URL `https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh` | tirioncode/tirion README |
| SonarQube MCP container `sonarsource/sonarqube-mcp`, env `SONARQUBE_TOKEN`, `SONARQUBE_ORG`, `SONARQUBE_URL`, `SONARQUBE_TOOLSETS`, `SONARQUBE_READ_ONLY` | sonarqube-mcp-server README |
| Scan action example uses `actions/checkout@v7` with `fetch-depth: 0` and `SONAR_TOKEN`; latest action tag v9.0.0 | sonarqube-scan-action README and tags |
| OSV-Scanner `scan source -r`, `--format json`, `fix --strategy=in-place -L`; `fix` can run package manager scripts | osv-scanner README |
| Jelly `--vulnerabilities <file>` takes entries `{osv, patterns}` or `{osv, loc}`; cannot combine with `--patterns` | jelly `src/typings/vulnerabilities.ts`, `src/main.ts` |
| Grype `--vex` suppresses `fixed` and `not_affected`; `vex-add` for others; `--show-suppressed` | grype source and README |
| Grype install `curl -sSfL https://get.anchore.io/grype \| sudo sh -s -- -b /usr/local/bin` | grype README |
| vexctl `create`, `merge`, `validate --strict`, `attest`, `filter` | vexctl README |
| OpenVEX v0.2.0 context, statuses, justifications; attestation predicate `https://openvex.dev/ns` | openvex/spec |
| DSSE PAE definition | dsse `protocol.md` |
| VEX-Bench: 75 tasks, 12 categories, adapters in `src/evaluate/agents/`, Dockerfiles per agent | vex-bench repo |
| Omega names present in source: `defineCrew`, `DurableRunController`, `DurableRunWorker`, `SqliteDurableRunStore.open`, `SubagentSupervisor`, `createShellSubagentProfile`, `createSpendBudgetLedger`, `createSpendBudgetedModelProvider`, `OmegaSpendBudgetExceededError`, `PermissionController`, `createGroundTruthContract`, `createGroundTruthReceipt`, `decidePromotion`, `createBitemporalEnvelope`, `createGatewayWebhookRegistry`, `defineWorkflow`, `AgentWorkflowRunner`, `McpStdioClient`, `importMcpTools` | omega repo source and docs |
| Omega names **not** found: `defineGroundTruthContract`, `createWebhookTrigger` | same (use the real names above) |
| `gh repo edit --visibility` requires `--accept-visibility-change-consequences` | `gh help repo edit` |
| KEV JSON feed URL `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json` | EclecticIQ CISA integration docs (default feed URL) |
| EPSS API `https://api.first.org/data/v1/epss?cve=` (beta) | api.first.org/epss |

- Tirion 0.5.0.983 (18 Dec 2026, Linux x86-64 cloud machine): the official installer verifies the release signature before installing. `tirion doctor --json` reports ok with 0 failures and 8 warnings; the one that blocks work is `provider:openai` not configured. `tirion auth login --device` signs in to a ChatGPT subscription with a device code; `tirion auth set` stores an API key. On this machine there is no command sandbox and no cron, so automations run only while Tirion is open.
- SonarQube Cloud Free plan (docs.sonarsource.com subscription plans page, read 18 Dec 2026): private projects allowed up to 50k LOC per organization; pull request analysis only when the target branch is main; custom quality gates not available.

- vexctl v0.4.4 (22 Dec 2026, built with `go install github.com/openvex/vexctl@v0.4.4`): there is no `validate` command. `vexctl merge` loads a document with openvex/go-vex and prints it back, so Lucubra checks the feed by that round trip. Earlier docs that said `vexctl validate --strict` were wrong and were corrected.
- Tirion 0.5.0 headless (22 Dec 2026): `--format result-json` prints one object with `schema_version`, `outcome.status`, `exit_code`, `exit_classification`, `tools`, `permissions`, `usage` and `error`; `--output-last-message <file>` saves the agent's last message. Seen from a run with no provider signed in.
- Omega 1.5.0 durable tasks (22 Dec 2026): `runOmegaDurableTaskEpoch` journals each step by idempotency key and replays succeeded `activity` steps; a `failed` step is final for its epoch (a rerun of the same epoch throws a transition conflict), so Lucubra retries as a new attempt `<epoch>:a<n>`. A step left `started` by a killed process is taken over with `takeOverStepIds`.

### Papers

All links in [RESEARCH.md](RESEARCH.md) were opened or found by search on 17 to 18 Dec 2026. Corrections made today: arXiv 2511.16858 is Ahmed et al. on test overfitting in SWE-bench (not a triage paper); VEX-Bench's justification result is "only one model passes 70% macro-F1".

## Open checks (confirm before relying on them)

| # | Question | How to check | Blocks |
| --- | --- | --- | --- |
| 1 | ~~Do the `@future-agi/omega-*` packages export the names the docs import from `@omega/*`?~~ Answered 18 Dec 2026: `node scripts/check-omega-exports.mjs` prints `all present` against 1.5.0. `createGroundTruthContract` lives in omega-memory and is re-exported by omega-core. Omega's quorum counts a refuter toward `minDecisiveOracles` and `minDistinctKinds`, and `freshnessMs` is recorded but not enforced, so `src/vex/promote.ts` adds both rules itself. | PLAN T-003 script | done |
| 2 | Tirion custom-agent file format in `.tirion/agents/` and how to invoke a named agent headless | `tirion help`, PLAN T-004 | T-014, T-033 |
| 3 | Tirion hook stdin payload field names (tool name, path) | Log a payload with a `PreToolUse` hook that writes stdin to a file | T-015 |
| 4 | Tirion `--model` flag (not on the automation page) | `tirion help` | cost control |
| 5 | Tirion MCP TOML key names (`[mcp.servers.<name>]`, `transport`) | `tirion help mcp` or `/config mcp-servers` | T-034 if done in Tirion |
| 6 | SonarQube taint rules on the free plan only for public projects? | Check target project rules after first scan | T-034 |
| 7 | SonarQube webhook HMAC header name | SonarQube Cloud webhook docs | T-032 |
| 8 | ~~Jelly pattern `call <lodash>.template` matches `_.template` and destructured imports~~ Answered 22 Dec 2026 with Jelly 0.13.0: both styles match; on target-app Jelly reports the semver.satisfies call and no lodash template call. | Run on target-app with both styles | done |
| 9 | Grype product matching for `dir:` scans against OpenVEX product ids (purl choice) | Run T-031 with two purl styles | T-031 |
| 10 | VEX-Bench Tirion adapter effort | Fork and try one case | T-037 |
| 11 | VEX-Bench EMNLP 2026 acceptance (README badge only) | Conference proceedings when out | wording only |
| 12 | Omega cryptographic pre-commit gate (mentioned in planning, not found in source) | Search source | do not claim it |
| 13 | `omega memory dream run --store ... --max-cost ...` and `omega memory lessons` CLI | `npx omega memory --help` | T-060 |
| 14 | SOC 2 CC8.1 points of focus wording (AICPA PDF needs a free account) | Read the PDF | report wording only |
| 15 | Node 22.18 type stripping runs `bin/lucubra.ts` directly | `node bin/lucubra.ts --help` | T-001 |
