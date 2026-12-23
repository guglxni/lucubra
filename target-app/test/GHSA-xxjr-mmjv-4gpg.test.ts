import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import _ from "lodash";
import { handle } from "../src/routes.ts";

// GHSA-xxjr-mmjv-4gpg (CVE-2025-13465) regression for the lodash upgrade.
// The app's caller-controlled lodash sink is GET /packages/label, which passes
// `as` to _.template. On lodash 4.17.23 the compiler still accepts code in
// options.imports keys, the template injection fixed in 4.18.0, so the route
// and the template sink are both exercised.
describe("GHSA-xxjr-mmjv-4gpg", () => {
  it("refuses a hostile template variable correctly and quickly", () => {
    const hostile = 'pkg) { return "pwned"; } function dummy(';
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;

    expect(reply).toEqual({ status: 400, body: { error: "unknown template variable" } });
    expect(elapsed).toBeLessThan(1_000);
  });

  it("rejects code hidden in a template imports key", () => {
    const imports = { 'x){return "pwned";}/*': 1 };
    expect(() => _.template("<%= value %>", { imports })).toThrow();
  });
});
