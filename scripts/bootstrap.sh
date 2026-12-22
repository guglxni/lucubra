#!/usr/bin/env bash
# Usage:
#   bash scripts/bootstrap.sh check   # show which tools are installed
#   bash scripts/bootstrap.sh refs    # shallow-clone reference repos into vendor-ref/ (read only)
set -euo pipefail
cmd="${1:-check}"

case "$cmd" in
  check)
    for t in node npm gh git tirion osv-scanner vexctl grype jelly docker; do
      if command -v "$t" >/dev/null 2>&1; then echo "ok      $t"; else echo "missing $t"; fi
    done
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
      && echo "ok      node >= 22.18" || echo "too old node (need 22.18 or newer)"
    ;;
  refs)
    mkdir -p vendor-ref
    grep -qx 'vendor-ref/' .gitignore 2>/dev/null || echo 'vendor-ref/' >> .gitignore
    while read -r repo dir; do
      [[ -z "$repo" ]] && continue
      if [[ -d "vendor-ref/$dir" ]]; then echo "skip $repo"; continue; fi
      gh repo clone "$repo" "vendor-ref/$dir" -- --depth 1
    done <<'LIST'
tirioncode/tirion tirion
future-agi/omega omega
SonarSource/sonarqube-mcp-server sonarqube-mcp-server
SonarSource/sonarqube-scan-action sonarqube-scan-action
google/osv-scanner osv-scanner
cs-au-dk/jelly jelly
sverweij/dependency-cruiser dependency-cruiser
openvex/spec openvex-spec
openvex/vexctl vexctl
openvex/go-vex go-vex
anchore/grype grype
steven1518/vex-bench vex-bench
cisagov/kev-data kev-data
secure-systems-lab/dsse dsse
in-toto/attestation in-toto-attestation
transparency-dev/merkle merkle
stryker-mutator/stryker-js stryker-js
open-telemetry/semantic-conventions-genai otel-genai
noahshinn/reflexion reflexion
OpenAutoCoder/Agentless agentless
LIST
    ;;
  *) echo "unknown command: $cmd" >&2; exit 1 ;;
esac
