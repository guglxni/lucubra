import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { handle } from "../src/routes.ts";

// GHSA-35jh-r3h4-6jhm (CVE-2021-23337): lodash 4.17.20 concatenates the
// template `variable` option into the compiled function body. The label route
// passes the caller's `as` value there, so a hostile value injects code and the
// route answers 200 with attacker-chosen text. 4.17.21 rejects such names, the
// template falls back to a with-statement and the route refuses the request.
describe("GHSA-35jh-r3h4-6jhm", () => {
  it("refuses a hostile template variable correctly and quickly", () => {
    const hostile = 'x) { return "injected"; }\nfunction f(';
    const started = performance.now();
    const reply = handle("GET", "/packages/label", { name: "api", as: hostile });
    const elapsed = performance.now() - started;

    expect(reply).toEqual({ status: 400, body: { error: "unknown template variable" } });
    expect(elapsed).toBeLessThan(1_000);
  });
});