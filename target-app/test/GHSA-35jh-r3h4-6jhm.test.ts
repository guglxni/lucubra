import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// CVE-2021-23337: lodash 4.17.20 inserts options.variable into the generated
// function without validation. This value closes the parameter list, returns a
// forged label, and turns the rest of the generated body into a second function.
// Lodash 4.17.21 rejects the invalid variable, so the route returns its 400 reply.
describe("GHSA-35jh-r3h4-6jhm", () => {
  it("rejects a hostile template variable correctly and quickly", () => {
    const hostile = "pkg) { return 'forged label'; }; function ignored(obj";
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;

    expect(reply).toEqual({ status: 400, body: { error: "unknown template variable" } });
    expect(elapsed).toBeLessThan(1_000);
  });
});
