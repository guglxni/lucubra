# REPOS

Every external repository this project uses or learns from. Each was checked on 18 Dec 2026 with `gh api search/repositories` or `git ls-remote` (license, stars, last push and default branch as GitHub reported them that day). Licenses marked NOASSERTION mean GitHub could not classify the file; read the LICENSE before copying any code.

**Rule:** clone into `vendor-ref/` for reading only. Nothing in `vendor-ref/` is imported, built or executed by Lucubra. Code reaches the project only as npm packages from REQUIREMENTS section 2, or as tools installed per SETUP.md.

```bash
mkdir -p vendor-ref && echo "vendor-ref/" >> .gitignore
```

`scripts/bootstrap.sh refs` runs every clone command below with `--depth 1`.

## A. The three required tools

| Repo | License | Stars | Last push | Branch | Role |
| --- | --- | --- | --- | --- | --- |
| [tirioncode/tirion](https://github.com/tirioncode/tirion) | NOASSERTION | 49 | 2026-12-16 | main | Releases and installer only (Sonar develops Tirion privately). Install script lives here |
| [future-agi/omega](https://github.com/future-agi/omega) | Apache-2.0 | 1.9k | 2026-12-18 | main | Runtime: crews, durable runs, memory, ground truth, budgets, approvals, MCP client |
| [SonarSource/sonarqube-mcp-server](https://github.com/SonarSource/sonarqube-mcp-server) | NOASSERTION | 703 | 2026-12-18 | master | MCP server for issues, gate, rules, coverage, status write-back |
| [SonarSource/sonarqube-scan-action](https://github.com/SonarSource/sonarqube-scan-action) | LGPL-3.0 | 406 | 2026-12-18 | master | GitHub Action that runs the scan (latest tag v9.0.0) |

```bash
gh repo clone tirioncode/tirion vendor-ref/tirion -- --depth 1
gh repo clone future-agi/omega vendor-ref/omega -- --depth 1
gh repo clone SonarSource/sonarqube-mcp-server vendor-ref/sonarqube-mcp-server -- --depth 1
gh repo clone SonarSource/sonarqube-scan-action vendor-ref/sonarqube-scan-action -- --depth 1
```

**What to read and how it plugs in**

- `vendor-ref/omega/docs/public-docs/`: `get-started/quickstart.md`, `orchestration/` (crews, durable runs), `memory/` (bitemporal envelopes, supersession, dream), `components/approvals-and-hitl.md`, `components/tools.md`, `integrations/tools/mcp.md`.
- `vendor-ref/omega/examples/cookbook/`: recipes 09 (budget-capped agent), 12 to 14 (approvals), 31 (verified claims), 32 (time travel and expiring lessons), 39 (crash-safe workflow), 41 (nightly scheduled agent), 46 (planner, solver, verifier), 47 (research review society), 52 (supervise CLI subagents, the pattern for running Tirion), 57 (OTLP trace export), 59 (proof receipts and promotion ledger), 62 (signed webhook agent), 77 (dreaming rollback).
- Omega docs import from `@omega/core`; in this repo use `@future-agi/omega-core` with the same names (PLAN T-003 checks every name).
- `vendor-ref/sonarqube-mcp-server/README.md`: container flags, `SONARQUBE_TOOLSETS`, `SONARQUBE_READ_ONLY`. The README pins images like `sonarsource/sonarqube-mcp:1.19.0.2785` for reproducible runs.
- `vendor-ref/sonarqube-scan-action/README.md`: workflow and `sonar-project.properties` (copied into `docs/templates/`).
- Tirion docs are on the web: https://www.tirioncode.com/docs/ (quickstart, automation, hooks, subagents, skills, MCP).

## B. Advisory intake, reachability and VEX

| Repo | License | Stars | Last push | Branch | Role |
| --- | --- | --- | --- | --- | --- |
| [google/osv-scanner](https://github.com/google/osv-scanner) | Apache-2.0 | 11.8k | 2026-12-17 | main | Lockfile scan, JSON output, guided `fix` |
| [cs-au-dk/jelly](https://github.com/cs-au-dk/jelly) | BSD-3-Clause | 450 | 2026-08-12 | master | Call graph and vulnerability reachability for JS/TS |
| [sverweij/dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | MIT | 7.5k | 2026-12-15 | main | Import graph (second static oracle, same kind as Jelly) |
| [openvex/spec](https://github.com/openvex/spec) | CC0-1.0 | 205 | 2026-10-30 | main | OpenVEX v0.2.0 spec and attestation guide |
| [openvex/vexctl](https://github.com/openvex/vexctl) | Apache-2.0 | 222 | 2026-12-16 | main | Create, merge, validate, attest VEX |
| [openvex/go-vex](https://github.com/openvex/go-vex) | Apache-2.0 | 74 | 2026-12-17 | main | Reference Go library (read for edge cases) |
| [anchore/grype](https://github.com/anchore/grype) | Apache-2.0 | 13.5k | 2026-12-17 | main | Scanner that reads OpenVEX with `--vex` (demo consumer) |
| [steven1518/vex-bench](https://github.com/steven1518/vex-bench) | MIT | 19 | 2026-09-25 | main | 75-task VEX benchmark for the calibration night |
| [cisagov/kev-data](https://github.com/cisagov/kev-data) | NOASSERTION | 164 | (default branch `develop`) | develop | Mirror of the KEV catalog |

```bash
gh repo clone google/osv-scanner vendor-ref/osv-scanner -- --depth 1
gh repo clone cs-au-dk/jelly vendor-ref/jelly -- --depth 1
gh repo clone sverweij/dependency-cruiser vendor-ref/dependency-cruiser -- --depth 1
gh repo clone openvex/spec vendor-ref/openvex-spec -- --depth 1
gh repo clone openvex/vexctl vendor-ref/vexctl -- --depth 1
gh repo clone openvex/go-vex vendor-ref/go-vex -- --depth 1
gh repo clone anchore/grype vendor-ref/grype -- --depth 1
gh repo clone steven1518/vex-bench vendor-ref/vex-bench -- --depth 1
gh repo clone cisagov/kev-data vendor-ref/kev-data -- --depth 1
```

**Integration notes**

- **OSV-Scanner.** `osv-scanner scan source -r target-app --format json > .cache/osv.json`. Formats include `json`, `sarif`, `table`, `markdown`, `html`, `cyclonedx-1`, `spdx-2-3`. Call analysis (`--call-analysis=all`) covers Go; it does not cover JavaScript, which is why Jelly is the JS tracer. Guided remediation: `osv-scanner fix --strategy=in-place -L package-lock.json` (or `--strategy=relax -M package.json -L package-lock.json`). The README warns that `fix` can run package manager scripts, so the Fixer runs it only inside the sandboxed worktree with `--ignore-scripts` on any later install.
- **Jelly.** `jelly --vulnerabilities .cache/vulns.json --vulnerabilities-full --typescript src/` with a JSON array. Each entry is `{ "osv": <OSV record>, "patterns": ["call <lodash>.template"] }` or uses `loc` instead of `patterns` (type in `src/typings/vulnerabilities.ts`). `--patterns` and `--vulnerabilities` cannot be used together (`src/main.ts`). Also useful: `-j cg.json`, `-m cg.html`, `--approx`, `--reachable-file`, `--matches-file`.
- **dependency-cruiser.** `npx dependency-cruiser src --include-only "^src" --output-type json`. Answers "does any shipped module import lodash at all".
- **OpenVEX spec.** `OPENVEX-SPEC.md` for fields and statuses; `ATTESTING.md` for predicate type `https://openvex.dev/ns`.
- **vexctl.** `vexctl create --product=<purl> --vuln=<id> --status=not_affected --justification=vulnerable_code_not_in_execute_path`, `vexctl merge` (also the load check; v0.4.4 has no `validate` command), `vexctl attest --attach --sign` (attach and sign need an OCI image and Sigstore, so stretch only).
- **Grype.** `--vex <file>` accepts one or more OpenVEX files; `fixed` and `not_affected` statements suppress matches by default; `--show-suppressed` lists them. Config `vex-add` (env `GRYPE_VEX_ADD`) also applies `affected` and `under_investigation`. Product matching for a `dir:` scan is an open check (VERIFICATION-LOG).
- **VEX-Bench.** `uv sync`, `uv run vex-bench download`, `./docker/build.sh`, `uv run vex-bench evaluate run --agent <name> --model <model> --repeats 1 --parallel 2 --timeout 600`, then `evaluate parse` and `evaluate metrics`. Adapters live in `src/evaluate/agents/` and are registered in the `AGENTS` dict in `__init__.py`; each needs `docker/<lang>.<agent>.Dockerfile`. A Tirion run needs a new `tirion.py`, a registry entry and three Dockerfiles in a fork: `gh repo fork steven1518/vex-bench --clone=false` then clone your fork.
- **KEV.** The CISA JSON feed is at https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json; the `cisagov/kev-data` repo mirrors it if that host is unreachable.
- **EPSS.** FIRST API: `https://api.first.org/data/v1/epss?cve=CVE-2021-23337` (marked beta on https://api.first.org/epss).

## C. Signing, attestations and the log

| Repo | License | Stars | Last push | Branch | Role |
| --- | --- | --- | --- | --- | --- |
| [secure-systems-lab/dsse](https://github.com/secure-systems-lab/dsse) | see repo | n/a | cloned OK | master | DSSE protocol (`protocol.md`, PAE) |
| [in-toto/attestation](https://github.com/in-toto/attestation) | NOASSERTION | 407 | 2026-12-11 | main | in-toto Statement v1 spec |
| [transparency-dev/merkle](https://github.com/transparency-dev/merkle) | Apache-2.0 | 42 | 2026-12-14 | main | RFC 9162 reference and test vectors |
| [sigstore/cosign](https://github.com/sigstore/cosign) | Apache-2.0 | 6.5k | 2026-12-17 | main | Stretch only |
| [sigstore/rekor](https://github.com/sigstore/rekor) | Apache-2.0 | 1.3k | 2026-12-16 | main | Stretch only (public anchoring) |
| [sigstore/sigstore-js](https://github.com/sigstore/sigstore-js) | Apache-2.0 | 190 | recent | main | Stretch only (`sigstore` 5.0.3 on npm) |

```bash
gh repo clone secure-systems-lab/dsse vendor-ref/dsse -- --depth 1
gh repo clone in-toto/attestation vendor-ref/in-toto-attestation -- --depth 1
gh repo clone transparency-dev/merkle vendor-ref/merkle -- --depth 1
```

**Integration notes**

- **DSSE.** Read `vendor-ref/dsse/protocol.md`. PAE is `"DSSEv1" SP LEN(type) SP type SP LEN(body) SP body`, lengths as ASCII decimal byte counts. Payload type for in-toto is `application/vnd.in-toto+json`.
- **in-toto.** `vendor-ref/in-toto-attestation/spec/v1/statement.md`: `_type` = `https://in-toto.io/Statement/v1`, `subject[]` with `name` and `digest`, `predicateType`, `predicate`.
- **Merkle vectors.** `vendor-ref/merkle/testonly/` holds the leaf inputs, node hashes and root hashes; `vendor-ref/merkle/proof/verify.go` has `VerifyInclusion` and `VerifyConsistency`. Port the constants to `test/vectors/rfc9162.ts` (Apache-2.0 attribution in the file header).

## D. Testing and contracts

| Repo | License | Stars | Last push | Branch | Role |
| --- | --- | --- | --- | --- | --- |
| [vitest-dev/vitest](https://github.com/vitest-dev/vitest) | MIT | 17.6k | 2026-12-18 | main | Tests, spies, coverage |
| [stryker-mutator/stryker-js](https://github.com/stryker-mutator/stryker-js) | Apache-2.0 | 3.5k | 2026-12-18 | master | Mutation testing |
| [colinhacks/zod](https://github.com/colinhacks/zod) | MIT | 44.6k | 2026-12-15 | main | Schemas |
| [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk) | see repo | 13.9k | recent | main | Only if calling MCP outside Omega |
| [open-telemetry/semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai) | Apache-2.0 | 619 | 2026-12-18 | main | GenAI span names |

```bash
gh repo clone stryker-mutator/stryker-js vendor-ref/stryker-js -- --depth 1
gh repo clone open-telemetry/semantic-conventions-genai vendor-ref/otel-genai -- --depth 1
```

- **Stryker.** Incremental docs: `npx stryker run --mutate "src/app.ts:5-7"`. Vitest runner: `testRunner: "vitest"` with `@stryker-mutator/vitest-runner`. Thresholds `{ high: 80, low: 60, break: null }` by default; Lucubra sets `break`.

## E. Target app and fallbacks

| Repo | License | Stars | Last push | Role |
| --- | --- | --- | --- | --- |
| [lodash/lodash](https://github.com/lodash/lodash) | NOASSERTION | 61.3k | 2026-10-01 | The seeded dependency. Pin `lodash@4.17.20`: it carries GHSA-35jh-r3h4-6jhm (CVE-2021-23337, fixed 4.17.21) and GHSA-r5fr-rjxr-66jc (CVE-2026-4800, `_.template` imports key bypass, fixed 4.18.0). Latest on npm is 4.18.1 |
| [OWASP/NodeGoat](https://github.com/OWASP/NodeGoat) | Apache-2.0 | 2.1k | 2024-06-15 | Fallback target if the custom app slips (old, many seeded flaws) |

Two template advisories on one function make a good demo: the second is a bypass of the first fix, and both are `not_affected` while the app never calls `_.template`. The flip night makes both reachable, and the Fixer must move to 4.18.x, not 4.17.21.

## F. Research code (read for ideas, not imported)

| Repo | License | Stars | Last push | Idea we take |
| --- | --- | --- | --- | --- |
| [noahshinn/reflexion](https://github.com/noahshinn/reflexion) | MIT | 3.5k | 2025-01-14 | Verbal lessons from failures (Learner) |
| [letta-ai/sleep-time-compute](https://github.com/letta-ai/sleep-time-compute) | MIT | 153 | recent | Consolidate between nights (dream run) |
| [getzep/graphiti](https://github.com/getzep/graphiti) | Apache-2.0 | 33.7k | recent | Bitemporal edges with validity intervals |
| [OpenAutoCoder/Agentless](https://github.com/OpenAutoCoder/Agentless) | MIT | 2.1k | 2024-12-22 | Localise, repair, validate pipeline (Fixer) |
| [SWE-agent/SWE-agent](https://github.com/SWE-agent/SWE-agent) | MIT | 21k | recent | Agent-computer interface lessons |
| [AutoCodeRoverSG/auto-code-rover](https://github.com/AutoCodeRoverSG/auto-code-rover) | Source-available (SONAR) | 3.1k | recent | Spectrum and AST search for localisation; do not copy code |

```bash
gh repo clone noahshinn/reflexion vendor-ref/reflexion -- --depth 1
gh repo clone OpenAutoCoder/Agentless vendor-ref/agentless -- --depth 1
```

## G. Other Night Shift entries (field check, do not copy)

`TPGoFighting/night-crew`, `Anirudh-0617/nightshift-crew`, `Dancan254/nightshift-ledger`, `Sridhar1030/nightShift`, `zohuyhieuzo03/nightshift-dependency-watch`, `dunoil/night-clerk`, `Avishkar74/heyBoss`. All existed on 18 Dec 2026. See [FIELD.md](FIELD.md).

## H. Re-check commands

```bash
# metadata for one repo
gh api repos/<owner>/<repo> --jq '{license: .license.spdx_id, stars: .stargazers_count, pushed: .pushed_at, branch: .default_branch}'
# search when a repo is not attached to your token
gh api -X GET search/repositories -f q='repo:<owner>/<repo>' --jq '.items[0] | {license: .license.spdx_id, stars: .stargazers_count, pushed: .pushed_at}'
# does it exist without the API
git ls-remote --heads https://github.com/<owner>/<repo> | head -3
# npm version
npm view <package> version
```
