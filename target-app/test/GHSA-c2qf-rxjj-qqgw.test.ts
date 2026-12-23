import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// semver 7.5.1 parses the raw range with greedy \s* regexes, so a long
// internal whitespace run backtracks quadratically in parseRange. 7.5.2
// collapses whitespace before parsing and uses safeRe, so the same request
// answers at once.
const hostileRange = `1.2.3${" ".repeat(50_000)}a`;

describe("GHSA-c2qf-rxjj-qqgw", () => {
  it("answers a hostile semver range correctly and quickly", () => {
    const started = performance.now();
    const reply = handle("GET", "/packages/compat", { name: "api", range: hostileRange });
    const elapsedMs = performance.now() - started;

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ compatible: false });
    expect(elapsedMs).toBeLessThan(250);
  });
});
