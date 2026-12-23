import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// GHSA-29mw-wpgm-hmr9 (CVE-2020-28500): lodash 4.17.20's trim family
// backtracks quadratically on a whitespace run that cannot reach the end of
// the string. The label route passes the caller's `as` value to _.template as
// the variable name, and 4.17.20 compiles that value into the template
// function, so a caller can reach _.trim with the hostile string. lodash
// 4.17.21 does not compile the caller's variable name into the function.
describe("GHSA-29mw-wpgm-hmr9", () => {
  it("answers a hostile template variable correctly and quickly", () => {
    const hostile = "x){_.trim('a'+' '.repeat(20000)+'b');return 'injected'}//";
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;
    const label = (reply.body as { label?: unknown }).label;

    // The route either refuses the variable or renders the package normally;
    // it must never return the label produced by the injected code.
    expect(reply.status === 400 || (reply.status === 200 && label === "api v2.4.1")).toBe(true);
    expect(elapsed).toBeLessThan(1_000);
  });
});
