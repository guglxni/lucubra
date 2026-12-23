import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// semver 7.5.1 scans this invalid range with a global regex and backtracks
// quadratically on the long run of v's. 7.5.2 rejects ranges over 256
// characters, so the same request answers at once.
const hostileRange = `1.2.3${"v".repeat(25_000)}`;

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
