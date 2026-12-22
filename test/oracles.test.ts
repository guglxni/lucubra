import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Finding } from "../src/contracts.ts";
import { JELLY_BIN, jellyInput, jellyPatterns, jellyVerdict, parseJellyMatches, runJelly } from "../src/oracle/jelly.ts";
import { refuteStatic, refuterVerdict } from "../src/oracle/refuter.ts";
import { probeSource, sourceLiterals } from "../src/probe/generate.ts";
import { probeVerdict, runProbes } from "../src/probe/run.ts";
import { symbolsFor } from "../src/scout/symbols.ts";
import type { Exec } from "../src/util/exec.ts";

const TARGET = new URL("../target-app", import.meta.url).pathname;
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const ctx = { baseSha: SHA, now: new Date("2026-12-22T01:00:00Z") };
const f = (id: string, name: string, version: string, fixedVersion: string | null = null, aliases: string[] = []) =>
  Finding.parse({ source: "osv", id, aliases, severity: "7.5", package: { ecosystem: "npm", name, version }, fixedVersion });
const template = f("GHSA-35jh-r3h4-6jhm", "lodash", "4.17.20", "4.17.21", ["CVE-2021-23337"]);
const range = f("GHSA-c2qf-rxjj-qqgw", "semver", "7.5.1", "7.5.2");
const unknown = f("GHSA-zzzz-zzzz-zzzz", "left-pad", "1.0.0");

describe("advisory symbols", () => {
  it("knows the seeded advisories and nothing it was not told", () => {
    expect(symbolsFor("GHSA-35jh-r3h4-6jhm")?.entryPoints).toEqual(["template"]);
    expect(symbolsFor("GHSA-c2qf-rxjj-qqgw")?.entryPoints).toContain("satisfies");
    expect(symbolsFor("GHSA-zzzz-zzzz-zzzz")).toBeNull();
  });
});

describe("Jelly tracer", () => {
  it("builds patterns and input only for advisories with entry points", () => {
    expect(jellyPatterns("minimist", ["default"])).toEqual(["call <minimist>"]);
    const { input, covered } = jellyInput([template, unknown]);
    expect([...covered]).toEqual(["GHSA-35jh-r3h4-6jhm"]);
    expect(input[0]!.patterns).toEqual(["call <lodash>.template"]);
    expect(input[0]!.osv.affected[0]!.ranges[0]!.events).toEqual([{ introduced: "0" }, { fixed: "4.17.21" }]);
  });

  it("parses the matches file and rejects anything else", () => {
    expect(parseJellyMatches('{"A":["x.ts:1:1:1:9"],"B":[]}')).toEqual({ A: ["x.ts:1:1:1:9"], B: [] });
    expect(() => parseJellyMatches("[]")).toThrow();
    expect(() => parseJellyMatches('{"A":[1]}')).toThrow();
  });

  it("turns matches into verdicts, and errors into unknown", async () => {
    const work = mkdtempSync(join(tmpdir(), "lc-jelly-"));
    const exec: Exec = async (_cmd, args) => {
      writeFileSync(args[args.indexOf("--matches-file") + 1]!, JSON.stringify({ "GHSA-35jh-r3h4-6jhm": [], "GHSA-c2qf-rxjj-qqgw": ["src/routes.ts:32:47:32:83"] }));
      return { code: 0, stdout: "", stderr: "" };
    };
    const run = await runJelly({ targetDir: TARGET, entry: "src/server.ts", findings: [template, range, unknown], workDir: work, exec });
    expect(jellyVerdict(template, run, ctx).verdict).toBe("not_reachable");
    expect(jellyVerdict(range, run, ctx)).toMatchObject({ verdict: "reachable", kind: "static_analysis" });
    expect(jellyVerdict(unknown, run, ctx).verdict).toBe("unknown");
    const absolute = { ...run, matches: { ...run.matches, [range.id]: ["/home/me/app/src/routes.ts:28:27:33:4"] } };
    expect(jellyVerdict(range, absolute, { ...ctx, root: "/home/me/app" }).detail).toBe("call graph reaches it at src/routes.ts:28:27:33:4");
    const broken = await runJelly({ targetDir: TARGET, entry: "src/server.ts", findings: [template], workDir: work, exec: async () => ({ code: null, stdout: "", stderr: "", spawnError: "ENOENT" }) });
    expect(jellyVerdict(template, broken, ctx)).toMatchObject({ verdict: "unknown", detail: "jelly did not start: ENOENT" });
  });
});

describe.skipIf(JELLY_BIN === "jelly" || !existsSync(join(TARGET, "node_modules", "semver")))("real Jelly on the target app", () => {
  it("finds the semver call and no lodash template call", async () => {
    const run = await runJelly({ targetDir: TARGET, entry: "src/server.ts", findings: [template, range], workDir: mkdtempSync(join(tmpdir(), "lc-jr-")) });
    expect(run.ok).toBe(true);
    expect(jellyVerdict(range, run, ctx).verdict).toBe("reachable");
    expect(jellyVerdict(template, run, ctx).verdict).toBe("not_reachable");
  }, 180_000);
});

describe("static refuter", () => {
  it("cannot refute lodash.template in the target app but refutes semver", () => {
    expect(refuterVerdict(template, TARGET, ["src"], ctx).verdict).toBe("not_reachable");
    const r = refuterVerdict(range, TARGET, ["src"], ctx);
    expect(r.verdict).toBe("reachable");
    expect(r.detail).toMatch(/semver\.satisfies/);
    expect(refuterVerdict(unknown, TARGET, ["src"], ctx).verdict).toBe("unknown");
  });

  it("treats named imports, dynamic access and iteration as refutations", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-ref-"));
    mkdirSync(join(dir, "src"));
    const scan = (code: string) => { writeFileSync(join(dir, "src", "a.ts"), code); return refuteStatic(dir, ["src"], "lodash", ["template"]).hits.map((h) => h.why); };
    expect(scan('import { template as t } from "lodash";\nt("x");')).toContain("imports template from lodash");
    expect(scan('import _ from "lodash";\nconst k = name;\n_[k]("x");')[0]).toMatch(/dynamic property access/);
    expect(scan('import _ from "lodash";\nObject.values(_);')[0]).toMatch(/iterates/);
    expect(scan('const _ = require("lodash");\n_["template"]("x");')).toContain('uses _["template"]');
    expect(scan('import _ from "lodash";\n_.get(o, "a");')).toEqual([]);
  });
});

describe("probe generator", () => {
  it("collects string literals from shipped source only", () => {
    const lits = sourceLiterals(TARGET);
    expect(lits).toContain("web");
    expect(lits).not.toContain("lodash");
  });

  it("writes a self-contained Vitest file", () => {
    const src = probeSource({ advisoryId: "X", pkg: "semver", entryPoints: ["satisfies"], routesImport: "../../src/routes.ts", routesExport: "routes", values: ["a"], resultFile: "/tmp/x.json" });
    expect(src).toContain('vi.mock("semver"');
    expect(src).toContain('const ENTRY = ["satisfies"]');
    expect(src).not.toMatch(/\{\{/);
  });
});

describe.skipIf(!existsSync(join(TARGET, "node_modules", "semver")))("probe run on the target app", () => {
  it("reaches semver.satisfies and never lodash.template", async () => {
    const out = await runProbes({ dir: TARGET, routesModule: "src/routes.ts", routesExport: "routes" }, [template, range, unknown]);
    expect(out.get(range.id)).toMatchObject({ status: "reached", hits: ["satisfies"] });
    expect(out.get(template.id)).toMatchObject({ status: "not_reached", hits: [] });
    expect(out.get(unknown.id)?.status).toBe("skipped");
    expect(probeVerdict(range, out.get(range.id), ctx)).toMatchObject({ verdict: "reachable", kind: "execution" });
    expect(probeVerdict(template, out.get(template.id), ctx).evidenceRef).toMatch(/^probe:sha256:[a-f0-9]{64}$/);
    expect(JSON.parse(readFileSync(out.get(template.id)!.resultFile!, "utf8")).calls).toBeGreaterThan(50);
  }, 120_000);
});
