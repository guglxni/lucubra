import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// GHSA-29mw-wpgm-hmr9 (CVE-2020-28500): lodash 4.17.20 trims with
// /^\s+|\s+$/g. The trailing alternative is retried at every offset of a
// whitespace run that a non-whitespace character keeps away from the end, so
// the work grows quadratically with the run length. The label route hands the
// caller's `as` value to _.template as the variable name, and 4.17.20 compiles
// it into the template function, so the injected body below reaches _.trim.
// lodash 4.17.21 trims with a linear scan and rejects a variable name holding
// these characters before it compiles the template.
describe("GHSA-29mw-wpgm-hmr9", () => {
  it("answers a hostile template variable correctly and quickly", () => {
    const hostile =
      "x) { _.trim('a' + ' '.repeat(200000) + 'b');" +
      " var pkg = { name: 'api', version: '2.4.1' };";
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;
    const label = (reply.body as { label?: unknown }).label;

    // The route either refuses the variable or renders the package normally.
    // On lodash 4.17.20 the injected body runs and the trim takes seconds, so
    // this call misses the budget.
    expect(reply.status === 400 || (reply.status === 200 && label === "api v2.4.1")).toBe(true);
    expect(elapsed).toBeLessThan(1_000);
  });
});
