---
name: reachability-probe
description: Writing and running a probe test that tries to reach a vulnerable dependency function from the app's public entry points. Use for the Prober agent and src/probe/.
---

# Reachability probe

A probe is one Vitest file at `probes/<advisory-id>/probe.test.ts`.

1. Spy on the vulnerable symbol before importing the app: `const spy = vi.spyOn(lodash, "template")` (adjust for ESM: spy on the module object the app imports, or use `vi.mock` with a passthrough wrapper).
2. Enumerate every public entry point (each HTTP route and method, each exported function). Route coverage must be 100%.
3. For each, send representative and adversarial input: the advisory's PoC payload shape if known, the fix commit's test input if known (Test Mimicry), empty and oversized values.
4. After all calls, print exactly `REACHED <route>` for each route that triggered the spy, or `NOT_REACHED` once if none did.
5. Never execute the PoC against the host system. The probe only calls the app in-process.

Mutation check (`src/probe/mutate.ts`): run Stryker with `--mutate` on the call site (for an affected claim) and confirm the spy assertion changes. A probe that does not notice the removal is not evidence.

The probe is an under-approximation: "reached" proves reach; "not reached" only says this probe did not find it. It never promotes alone.
