import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// GHSA-xxjr-mmjv-4gpg (CVE-2025-13465) regression for the lodash upgrade.
// No route calls the advisory's unset/omit/pullAt path, but the label route does
// pass caller input to _.template. On lodash 4.17.20 a hostile `as` is compiled
// into the generated function instead of rejected, so this test fails there and
// pins correct, fast behavior on 4.17.23.
describe("GHSA-xxjr-mmjv-4gpg", () => {
  it("refuses a hostile template variable correctly and quickly", () => {
    const hostile = 'pkg) { return "pwned"; } function dummy(';
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;

    expect(reply).toEqual({ status: 400, body: { error: "unknown template variable" } });
    expect(elapsed).toBeLessThan(1_000);
  });
});
