# SETUP

Step by step, from an empty machine to a first night. Every command here was checked against the tool's own docs or source on 18 Dec 2026 unless marked **(confirm)**. Where a value is yours to choose, it is in angle brackets.


## Before tonight's run (Mac mini, Tue 22 Dec)

The qualifying run starts at 1:00 AM IST and runs 6.5 hours. Do these in order on the Mac, in the clone at `/Volumes/macext/lucubra`:

```bash
# 1. Latest code and the target app's pinned dependencies (Jelly now comes with npm ci)
git checkout main && git pull --ff-only
npm ci && npm run setup:target

# 2. Tools the night calls (the Mac session installed vexctl and grype on 18 Dec; skip what is there)
brew install osv-scanner grype
go install github.com/openvex/vexctl@v0.4.4

# 3. Tirion (optional for the run; when signed in it adds the model refuter)
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
tirion auth login --setup
tirion doctor --json                           # "ok": true, no warning on the provider line

# 4. One test cycle under its own name, so it does not start tonight's night early
node --no-warnings bin/lucubra.ts night --date test
node bin/lucubra.ts verify --dir . --key keys/lucubra.pub   # after PR #1 is merged and pulled

# 5. Schedule the night for 1:00 AM
cp scripts/com.lucubra.night.plist ~/Library/LaunchAgents/
#    edit REPO_DIR and NODE_DIR in it, then:
launchctl load ~/Library/LaunchAgents/com.lucubra.night.plist
```

Merge PR #1 (it only adds `keys/lucubra.pub`) before step 4's verify. The night signs with `~/.lucubra/lucubra.key`. If the Mac session's own LaunchAgent is already loaded, unload it first (`launchctl unload <its plist>`) so only one night starts. During the run, do not touch the Mac or answer any agent: that breaks "unattended". In the morning the log is `runs/2026-12-22.jsonl` and the report is `report/2026-12-22.md`; `LC_PUSH=1` in the plist's environment makes the runner commit and push them when the night ends.
## 0. Accounts you need

| Account | Why | Link |
| --- | --- | --- |
| GitHub (guglxni) | Repo, Actions, PRs | https://github.com |
| Tirion | Required build tool | Sign-up link from the hackathon page: https://fandf.co/4fYVui1, quickstart https://www.tirioncode.com/docs/quickstart/ |
| SonarQube Cloud (free) | Quality gate, taint analysis, MCP server | https://www.sonarsource.com/products/sonarqube/cloud/signup-free/ |
| Future AGI (optional) | Hosted tracing for Omega (`FI_API_KEY`) | https://futureagi.com |
| Model provider for Omega agents | Justifier, Refuter, Learner (any provider Omega supports) | see Omega docs, "models and providers" |

## 1. Local tools

```bash
# Node 22.18 or newer (Omega CLI engines field)
node -v

# GitHub CLI
gh --version && gh auth login            # choose GitHub.com, HTTPS, browser
gh auth status

# Tirion (official installer from the tirioncode/tirion repo)
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
tirion auth login --setup               # pick the provider and model, then sign in (API key or subscription)
#   ChatGPT subscription on a machine with no browser: tirion auth login --device
tirion auth status                       # each provider profile and where its credential comes from
tirion doctor --json                     # want "ok": true and no warning on the provider row
tirion update install                    # later, to update

# Turn Tirion telemetry and trace uploads off (optional), in $TIRION_HOME/config/user-settings.toml:
#   [telemetry]
#   enabled = false
#   [traces]
#   uploads_enabled = false

# OSV-Scanner v2
brew install osv-scanner                 # or:
go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest

# vexctl
brew install vexctl                      # or:
go install github.com/openvex/vexctl@latest

# Grype (official install script from the anchore/grype README)
curl -sSfL https://get.anchore.io/grype | sudo sh -s -- -b /usr/local/bin
grype version

# Jelly (call graphs and vulnerability reachability)
npm install -g @cs-au-dk/jelly

# Docker, for the SonarQube MCP server
docker run --rm hello-world
```

## 2. Create the repo with gh

Run on your own machine:

```bash
gh repo create guglxni/lucubra --private \
  --description "Overnight exploitability desk: evidence-carrying OpenVEX on Tirion, Omega and SonarQube"
```

If you want an AI session to push to it, give the Claude GitHub App access to this repo: https://github.com/apps/claude/installations/select_target, pick your account, then "Only select repositories" and add `lucubra`.

Then push this documentation suite as the first commit:

```bash
gh repo clone guglxni/lucubra
cd lucubra
cp -R /path/to/lucubra-docs/. .       # the suite from this delivery
git add -A
git commit -m "Add Lucubra documentation suite"
git push -u origin main
```

Create the target app repo the agents will work on (separate, so the desk and its subject stay apart):

```bash
gh repo create guglxni/lucubra-target --private --description "Seeded target app for Lucubra"
```

Useful gh commands during the build:

```bash
gh run list --repo guglxni/lucubra --limit 5
gh run watch --repo guglxni/lucubra
gh pr list --repo guglxni/lucubra-target
gh api repos/guglxni/lucubra-target/pulls/<n>/merge -X PUT -f merge_method=squash   # what `mergeArgs` in src/verify/gate.ts builds
gh release create v0.1.0 vex/lucubra.openvex.json --repo guglxni/lucubra --notes "First feed"
gh repo edit guglxni/lucubra --visibility public --accept-visibility-change-consequences   # only at submission
```

The hackathon requires the repo to be public at submission. Keep it private until you are ready.

## 3. Reference clones

Clone the upstream repos you will read while building into `vendor-ref/` (git-ignored, read only, never imported). The full list with what to read in each is in [REPOS.md](REPOS.md). Shortcut:

```bash
bash scripts/bootstrap.sh refs
```

## 4. Install project dependencies

After PLAN task T-001 creates `package.json`:

```bash
npm i @future-agi/omega-core @future-agi/omega-memory @future-agi/omega-sdk zod
npm i -D @future-agi/omega vitest @vitest/coverage-v8 @stryker-mutator/core @stryker-mutator/vitest-runner \
        @cs-au-dk/jelly dependency-cruiser typescript @types/node
npm i @modelcontextprotocol/sdk          # only if you call the SonarQube MCP server outside Omega
npm ci --ignore-scripts                  # what CI and the ladder run
```

Never install `@omega/*` from npm. The Omega README is explicit that only the `@future-agi/omega-*` names are published by Future AGI.

## 5. SonarQube Cloud

1. Sign in with GitHub, import `guglxni/lucubra` and `guglxni/lucubra-target`. Keep Automatic Analysis on: SonarQube Cloud then scans `main` and every pull request itself, with no token and no workflow file. It does not read coverage reports; the ladder checks coverage instead.
2. No token is needed to read the gate and issues of a public project. A private project needs `SONARQUBE_TOKEN` (section 9).
3. Do not add a scan workflow while Automatic Analysis is on; the two conflict. If you prefer GitHub Actions, turn Automatic Analysis off, then use [templates/github-workflows/sonar.yml](templates/github-workflows/sonar.yml) with a `SONAR_TOKEN` repo secret. Copy [templates/sonar-project.properties](templates/sonar-project.properties) to the repo root. Fill in `sonar.organization` and `sonar.projectKey` from the SonarQube project page.
4. Taint analysis (the `jssecurity`/`tssecurity` rules that the SonarQube oracle reads) may only run for public projects on the free plan **(confirm on day one by checking the target project's rules)**. If so, make `lucubra-target` public early; it holds only seeded demo code.
5. Webhook (for the trigger): project Administration, Webhooks, URL of your worker's endpoint, and a secret. SonarQube signs the body with HMAC-SHA256 using that secret. The header name is **(confirm)** in SonarQube Cloud docs before writing R-IN-4.

## 6. SonarQube MCP server

The same container serves Tirion and Omega.

```bash
export SONARQUBE_TOKEN=<token>            # set in your shell profile, not on the command line
export SONARQUBE_ORG=<org key>
docker run --init --pull=always -i --rm -e SONARQUBE_TOKEN -e SONARQUBE_ORG sonarsource/sonarqube-mcp
# For SonarQube Cloud US or AU, also pass -e SONARQUBE_URL with https://sonarqube.us or https://sonarqube.au
# Narrow tools: -e SONARQUBE_TOOLSETS=issues,quality-gates,rules,coverage  ; read only: -e SONARQUBE_READ_ONLY=true
```

**In Tirion** (`/config mcp-servers`, or TOML in your Tirion config) **(confirm key names with `tirion help mcp`)**:

```toml
[mcp.servers.sonarqube]
transport = "stdio"
command = "docker"
args = ["run", "--init", "--pull=always", "-i", "--rm", "-e", "SONARQUBE_TOKEN", "-e", "SONARQUBE_ORG", "sonarsource/sonarqube-mcp"]

[mcp.servers.sonarqube.env]
SONARQUBE_TOKEN = "<token>"
SONARQUBE_ORG = "<org>"
```

A server shared through the repo needs each person to run `/trust` in Tirion.

**In Omega** (from the Omega MCP integration docs; import from `@future-agi/omega-core`):

```ts
import { importMcpTools, McpStdioClient } from "@future-agi/omega-core";

const sonar = new McpStdioClient({
  command: "docker",
  args: ["run", "--init", "--pull=always", "-i", "--rm", "-e", "SONARQUBE_TOKEN", "-e", "SONARQUBE_ORG", "sonarsource/sonarqube-mcp"],
  env: { SONARQUBE_TOKEN: process.env.SONARQUBE_TOKEN!, SONARQUBE_ORG: process.env.SONARQUBE_ORG! },
  requestTimeoutMs: 60_000,
});
const tools = await importMcpTools(sonar, { namePrefix: "sonar_" });
```

Imported MCP tools are treated as high risk, so every call reaches the approval handler. Annotate read tools (`sonar_search_sonar_issues_in_projects`, `sonar_get_project_quality_gate_status`, `sonar_show_rule`) as low risk and leave `sonar_change_sonar_issue_status` as high (queued).

Tools Lucubra uses: `search_sonar_issues_in_projects`, `get_project_quality_gate_status`, `show_rule`, `get_file_coverage_details`, `list_pull_requests`, `change_sonar_issue_status` (after approval), `search_security_hotspots` and `change_security_hotspot_status` (stretch). Not used: `search_dependency_risks` and `get_upstream_call_flow` (need paid features).

## 7. Tirion project setup

```bash
cd lucubra
tirion            # interactive once, sign in
/context          # check AGENTS.md is loaded and under the 32 KB budget
/hooks list       # see .tirion/hooks.json
/hooks trust <handle>   # approve the repo hooks for yourself
/skill tirion-headless  # check a skill loads from .agents/skills
```

Custom agents in `.tirion/agents/*.md` are listed in Tirion's subagent docs, but the file format is not documented. PLAN task T-004 confirms it with `tirion help`. Until then, every agent file also works as a prompt passed with `-p @.tirion/agents/<name>.md`.

Headless call shape used everywhere in code:

```bash
tirion -p @prompts/out/probe-GHSA-35jh-r3h4-6jhm.md \
  --cd ../wt/lc-GHSA-35jh-r3h4-6jhm-a1b2c3d \
  --format result-json \
  --prompt-permission-mode fail-on-ask \
  --timeout 900
# exit 0 ok, 1 failed or stopped (includes an approval request under fail-on-ask),
# 2 malformed, 3 name not found, 75 provider connection lost (safe to rerun with --resume <session_id>),
# 130 or 143 signal or timeout
```

## 8. Signing key

```bash
mkdir -p ~/.lucubra && chmod 700 ~/.lucubra
node -e "const {generateKeyPairSync}=require('node:crypto');const k=generateKeyPairSync('ed25519');require('fs').writeFileSync(process.env.HOME+'/.lucubra/lucubra.key',k.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});require('fs').mkdirSync('keys',{recursive:true});require('fs').writeFileSync('keys/lucubra.pub',k.publicKey.export({type:'spki',format:'pem'}))"
```

The private key stays in `~/.lucubra/`. Only `keys/lucubra.pub` is committed. Do not export the key path into Tirion's environment.

## 9. Environment variables

| Name | Used by | Where to set |
| --- | --- | --- |
| `SONAR_TOKEN` | GitHub Actions scan, only if you replace Automatic Analysis | repo secret |
| `SONARQUBE_TOKEN`, `SONARQUBE_ORG` | MCP server | shell profile |
| `LUCUBRA_KEY` | path to the private key | shell profile, worker only |
| `LUCUBRA_WEBHOOK_SECRET` | webhook HMAC check | shell profile, worker only |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | trace export | optional |
| `FI_API_KEY` | Future AGI tracing | optional |
| provider key for Omega agents | Justifier, Refuter | shell profile |

## 10. First night

```bash
node bin/lucubra.ts night --run-store .omega/runs.sqlite --budget-usd 2
node bin/lucubra.ts verify --dir . --key keys/lucubra.pub
node bin/lucubra.ts report
```

For the nightly schedule, Omega cookbook recipe 41 shows `omega durable-task due-run` and `omega worker` with `--run-store .omega/runs.sqlite`. A plain cron line that runs `lucubra night` at 01:00 also works.
