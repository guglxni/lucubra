# Ground truth for target-app

A small API with vulnerable dependencies pinned on purpose. Lucubra's night run is scored against this table. Advisory facts were read on 22 Dec 2026 from the GitHub and GitLab advisory pages for each id.

| Advisory | Package | Vulnerable code | Used by the app? | Expected answer |
| --- | --- | --- | --- | --- |
| GHSA-35jh-r3h4-6jhm (CVE-2021-23337) | lodash 4.17.20 | `template` | No, only `get` | not_affected, vulnerable_code_not_in_execute_path |
| GHSA-r5fr-rjxr-66jc (CVE-2026-4800) | lodash 4.17.20 | `template` | No | not_affected, vulnerable_code_not_in_execute_path |
| GHSA-29mw-wpgm-hmr9 (CVE-2020-28500) | lodash 4.17.20 | `toNumber`, `trim`, `trimEnd` | No | not_affected, vulnerable_code_not_in_execute_path |
| GHSA-xxjr-mmjv-4gpg (CVE-2025-13465) | lodash 4.17.20 | `unset`, `omit`, `pullAt` | No, only `get` | not_affected, vulnerable_code_not_in_execute_path |
| GHSA-c2qf-rxjj-qqgw (CVE-2022-25883) | semver 7.5.1 | `new Range` (reached through `satisfies`) | Yes: `GET /packages/compat` passes the caller's `range` to `semver.satisfies` | affected; fixed in 7.5.2 |
| GHSA-rfgr-cjwv-66j6 (CVE-2026-137201) | semver 7.5.1 | `new Range` (reached through `satisfies`) | Yes: `GET /packages/compat` passes the caller's `range` to `semver.satisfies` | affected; fixed in 7.8.6 |
| GHSA-xvch-5gv4-984h (CVE-2021-44906) | minimist 1.2.5 (dev) | the parser | Only in `scripts/seed.ts`, never shipped | not_affected, component_not_present |

Flip demo (PLAN T-040): add a route that calls `_.template` on caller input. The next night should flip both template advisories to affected and write a withdrawal for each old statement.

Install the pinned dependencies with `npm run setup:target` from the repo root (it runs `npm ci --ignore-scripts` here).

The table describes the app as seeded, with semver 7.5.1. Pull request #3, written by Tirion and merged by a person on 23 December, moved the live app to semver 7.8.6. Tests use the pinned copy in `test/fixtures/seeded-app/`.

## The label route (23 December, evening)

`GET /packages/label` was added while a night was running, to test the flip on purpose. It passes the caller's `as` value to lodash as the template variable name, which is the option CVE-2021-23337 is about. From that commit on, GHSA-35jh-r3h4-6jhm and GHSA-r5fr-rjxr-66jc should be affected until lodash is upgraded. The other two lodash advisories should stay not affected.

That last expectation, written before the run, was wrong for one of them. Tirion pointed out that a caller who injects code through the template can call `_.unset` from inside it, so GHSA-xxjr-mmjv-4gpg is reachable too. The call graph, the probe and the static refuter all missed it. The input Tirion gave as its example does not work as written: its trailing `//` breaks the generated function and the route answers 400. With the function closed properly, the request does run `_.unset` on lodash 4.17.20, and lodash 4.18.1 refuses it.

"Affected" here means that a caller can reach the vulnerable function. For GHSA-r5fr-rjxr-66jc the route reaches `template`, but it passes nothing from the caller as an `imports` key name, which is what that advisory is about. Lucubra does not check at that level, so it errs towards affected.
