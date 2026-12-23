import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Finding } from "../src/contracts.ts";
import { requestPlan, runHttpProbes } from "../src/probe/http.ts";

const finding = (id: string, name: string): Finding => ({ id, aliases: [], package: { name, version: "1.0.0", ecosystem: "npm" }, severity: "HIGH", fixedVersion: null, source: "osv" }) as unknown as Finding;
const OMIT = "GHSA-xxjr-mmjv-4gpg";
const TEMPLATE = "GHSA-r5fr-rjxr-66jc";

/** A small server around a stand-in for lodash, so no real vulnerable package is needed. */
const server = (route: string) => `
const http = require("node:http");
const _ = require("lodash");
http.createServer((req, res) => {
  const query = Object.fromEntries(new URL(req.url, "http://x").searchParams);
  ${route}
  res.end("ok");
}).listen(Number(process.argv[2]), "127.0.0.1");
`;
const LODASH = `
function lodash(v) { return Object.create(lodash.prototype, { v: { value: v } }); }
for (const name of ["template", "unset", "omit", "pullAt"]) { lodash[name] = () => name; lodash.prototype[name] = () => name; }
lodash.runInContext = () => { const copy = Object.assign(function () {}, lodash); for (const n of ["template", "unset", "omit", "pullAt"]) copy[n] = () => n; return copy; };
module.exports = lodash;
`;

describe("http probe", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lucubra-http-"));
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "node_modules", "lodash"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "lodash", "index.js"), LODASH);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const probe = async (route: string, paths = ["/"]) => {
    writeFileSync(join(dir, "src", "server.js"), server(route));
    return runHttpProbes({ dir, scanDirs: ["src"], http: { start: ["src/server.js", "{port}"], paths } }, [finding(OMIT, "lodash"), finding(TEMPLATE, "lodash")]);
  };

  it("reports a clean server as not reached, with every recorder proved", async () => {
    const out = await probe("query.name;");
    expect(out.get(OMIT)).toMatchObject({ status: "not_reached", hits: [] });
    expect(out.get(TEMPLATE)).toMatchObject({ status: "not_reached" });
  });

  it("finds a call behind a query value, and only for the advisory it belongs to", async () => {
    const out = await probe('if (query.mode === "deep") _.omit({}, "a");');
    expect(out.get(OMIT)).toMatchObject({ status: "reached", hits: ["omit"] });
    expect(out.get(TEMPLATE)).toMatchObject({ status: "not_reached" });
  });

  it("finds a call through a chain and through a fresh copy of the library", async () => {
    expect((await probe('_([]).pullAt(0);')).get(OMIT)).toMatchObject({ status: "reached", hits: ["pullAt"] });
    expect((await probe('_.runInContext().template("a");')).get(TEMPLATE)).toMatchObject({ status: "reached", hits: ["template"] });
  });

  it("never calls silence evidence", async () => {
    expect((await probe('if (req.url.startsWith("/gone")) res.statusCode = 404;', ["/", "/gone"])).get(OMIT)).toMatchObject({ status: "error", detail: "no successful answer from /gone" });
    expect((await probe("process.exit(1);")).get(OMIT)!.status).toBe("error");
    writeFileSync(join(dir, "node_modules", "lodash", "index.js"), "module.exports = Object.freeze({ omit() {}, unset() {}, pullAt() {}, template() {} });");
    expect((await probe("")).get(OMIT)).toMatchObject({ status: "error", detail: "probe was blind to entry point(s): unset, omit, pullAt" });
  }, 30_000);

  it("keeps the caller's secrets away from the server", async () => {
    process.env["LUCUBRA_TEST_SECRET"] = "x";
    try {
      const out = await probe('if (process.env.LUCUBRA_TEST_SECRET) _.omit({}, "a");');
      expect(out.get(OMIT)).toMatchObject({ status: "not_reached" });
    } finally { delete process.env["LUCUBRA_TEST_SECRET"]; }
  });

  it("keeps writes and deletes when the plan is cut to size", () => {
    const plan = requestPlan(["/a"], Array.from({ length: 200 }, (_, i) => `k${i}`), Array.from({ length: 50 }, (_, i) => `v${i}`));
    expect(plan).toHaveLength(3000);
    expect(plan.at(-1)).toEqual({ method: "DELETE", path: "/a" });
  });
});
