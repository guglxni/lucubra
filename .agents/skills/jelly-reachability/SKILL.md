---
name: jelly-reachability
description: Building Jelly vulnerability input files and reading the matches to decide static reachability. Use for the Tracer and src/oracle/jelly.ts.
---

# Jelly reachability

Install: `npm install -g @cs-au-dk/jelly` (0.13.0 on 18 Dec 2026).

Input file `.cache/vulns.json`, an array (type in jelly `src/typings/vulnerabilities.ts`):

```json
[
  {
    "osv": { "id": "GHSA-35jh-r3h4-6jhm",
             "affected": [{ "package": { "name": "lodash" },
                            "ranges": [{ "events": [{ "introduced": "0" }, { "fixed": "4.17.21" }] }] }] },
    "patterns": ["call <lodash>.template"]
  }
]
```

Run: `jelly --vulnerabilities .cache/vulns.json --vulnerabilities-full --typescript -j .cache/cg.json src/`

- Do not pass `--patterns` together with `--vulnerabilities` (Jelly rejects it).
- Try `--approx` to add dynamically observed edges when results look incomplete.
- Pattern syntax follows the sample in jelly `tests/vulnerabilities/sample.json` (`call <pkg>.fn`). Open check: confirm it matches `_.template(...)` and `import { template } from "lodash"` both.

Output to `OracleVerdict`: `kind: "static_analysis"`, `verdict` reachable if any match, `evidenceRef` the sha256 of the full report, `detail` the shortest path if printed.

Static "not reachable" can be wrong when calls are dynamic. It is one oracle, never a decision.
