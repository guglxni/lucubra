import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// GHSA-rfgr-cjwv-66j6 (CVE-2026-137201): semver 7.5.1 parses ranges through
// COMPARATORTRIM in internal/re.js. Its [v=\s]* alternatives backtrack over a
// long run of "v" at every offset, so a hostile range stalls the route.
describe("GHSA-rfgr-cjwv-66j6", () => {
  it("answers a hostile range correctly and quickly", () => {
    const hostile = "v".repeat(30_000);
    const started = performance.now();
    const reply = handle("GET", "/packages/compat", { name: "api", range: hostile });
    const elapsed = performance.now() - started;

    expect(reply).toEqual({ status: 200, body: { compatible: false } });
    expect(elapsed).toBeLessThan(1_000);
  });
});