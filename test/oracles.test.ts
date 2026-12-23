import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Finding } from "../src/contracts.ts";
import { JELLY_BIN, jellyInput, jellyPatterns, jellyVerdict, parseJellyMatches, runJelly } from "../src/oracle/jelly.ts";
import { refuteStatic, refuterVerdict } from "../src/oracle/refuter.ts";
import { probeSource, relImport, sourceLiterals } from "../src/probe/generate.ts";
import { probeVerdict, runProbes, VITEST_BIN } from "../src/probe/run.ts";
import { symbolsFor } from "../src/scout/symbols.ts";
import { defaultExec, type Exec } from "../src/util/exec.ts";
import { seededApp } from "./helpers/seeded-app.ts";

const TARGET = seededApp();
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const ctx = { baseSha: SHA, now: new Date("2026-12-22T01:00:00Z") };
const f = (id: string, name: string, version: string, fixedVersion: string | null = null, aliases: string[] = []) =>
  Finding.parse({ source: "osv", id, aliases, severity: "7.5", package: { ecosystem: "npm", name, version }, fixedVersion });
const template = f("GHSA-35jh-r3h4-6jhm", "lodash", "4.17.20", "4.17.21", ["CVE-2021-23337"]);
const redos = f("GHSA-29mw-wpgm-hmr9", "lodash", "4.17.20", "4.17.21");
const range = f("GHSA-c2qf-rxjj-qqgw", "semver", "7.5.1", "7.5.2");
const minimist = f("GHSA-xvch-5gv4-984h", "minimist", "1.2.5");
const unknown = f("GHSA-zzzz-zzzz-zzzz", "left-pad", "1.0.0");

function tempApp(routes: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lc-probe-")));
  symlinkSync(join(TARGET, "node_modules"), join(dir, "node_modules"), "dir");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "routes.ts"), routes);
  return dir;
}

const targetOf = (dir: string) => ({ dir, routesModule: "src/routes.ts", routesExport: "routes" });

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
    // Command line parsers also call their argument list `_`. A number is not a function name.
    expect(scan('const _ = require("lodash");\nconst source = argv._[0];')).toEqual([]);
    expect(scan('const _ = require("lodash");\ndb._[name]("x");')[0]).toMatch(/dynamic property access/);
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
    expect(src).toContain(JSON.stringify('<% _.satisfies("a", "b") %>'));
    expect(src).not.toMatch(/\{\{/);
  });
});

describe.skipIf(!existsSync(join(TARGET, "node_modules", "lodash")) || !existsSync(join(TARGET, "node_modules", "minimist")))("probe instrumentation on a temp app", () => {
  const writeResult = (result: unknown): Exec => async (_cmd: string, args: string[]) => {
    const probe = args.find((a) => a.endsWith(".test.ts"))!;
    writeFileSync(probe.replace(/\.test\.ts$/, ".result.json"), JSON.stringify(result));
    return { code: 0, stdout: "", stderr: "" };
  };

  it("reaches lodash.template through the default import", async () => {
    const dir = tempApp(`import _ from "lodash";
export const routes = {
  "GET /render": (q: Record<string, string | undefined>) => ({ status: 200, body: _.template(q.tpl ?? "")({}) }),
};`);
    const out = await runProbes(targetOf(dir), [template]);
    expect(out.get(template.id)).toMatchObject({ status: "reached", hits: ["template"] });
  }, 60_000);

  it("reaches lodash.template through a named import", async () => {
    const dir = tempApp(`import { template } from "lodash";
export const routes = {
  "GET /render": (q: Record<string, string | undefined>) => ({ status: 200, body: template(q.tpl ?? "")({}) }),
};`);
    const out = await runProbes(targetOf(dir), [template]);
    expect(out.get(template.id)).toMatchObject({ status: "reached", hits: ["template"] });
  }, 60_000);

  it("keeps a function default export reachable", async () => {
    const dir = tempApp(`import minimist from "minimist";
export const routes = {
  "GET /parse": (q: Record<string, string | undefined>) => ({ status: 200, body: minimist([q.arg ?? "x"]) }),
};`);
    const out = await runProbes(targetOf(dir), [minimist]);
    expect(out.get(minimist.id)).toMatchObject({ status: "reached", hits: ["default"] });
  }, 60_000);

  it("reports not reached with an empty blind list when the route only calls _.get", async () => {
    const dir = tempApp(`import _ from "lodash";
export const routes = {
  "GET /get": (q: Record<string, string | undefined>) => ({ status: 200, body: _.get({ owner: { team: "platform" } }, q.path ?? "owner.team") }),
};`);
    const out = await runProbes(targetOf(dir), [template]);
    expect(out.get(template.id)).toMatchObject({ status: "not_reached", hits: [] });
    const res = JSON.parse(readFileSync(out.get(template.id)!.resultFile!, "utf8"));
    expect(res.instrumented).toEqual(["template"]);
    expect(res.blind).toEqual([]);
  }, 60_000);

  it("reaches trim through lodash template imports for the toNumber, trim and trimEnd advisory", async () => {
    const dir = tempApp(`import _ from "lodash";
export const routes = {
  "GET /render": (q: Record<string, string | undefined>) => {
    const render = _.template(q.tpl ?? "");
    return { status: 200, body: render({}) };
  },
};`);
    const out = await runProbes(targetOf(dir), [redos]);
    expect(out.get(redos.id)).toMatchObject({ status: "reached" });
    const res = JSON.parse(readFileSync(out.get(redos.id)!.resultFile!, "utf8"));
    expect(res.instrumented).toEqual(["toNumber", "trim", "trimEnd"]);
    expect(res.blind).toEqual([]);
    expect(res.hits).toEqual(expect.arrayContaining(["trim"]));
  }, 60_000);

  it("marks an entry point that the package does not have as blind", async () => {
    const dir = tempApp(`import _ from "lodash";
export const routes = {
  "GET /get": (q: Record<string, string | undefined>) => ({ status: 200, body: _.get({}, q.key ?? "a") }),
};`);
    const dirProbes = join(dir, ".lucubra", "probes");
    mkdirSync(dirProbes, { recursive: true });
    const file = join(dirProbes, "missing.test.ts");
    const resultFile = join(dirProbes, "missing.result.json");
    writeFileSync(file, probeSource({
      advisoryId: "X",
      pkg: "lodash",
      entryPoints: ["template", "doesNotExist"],
      routesImport: relImport(dirProbes, join(dir, "src", "routes.ts")),
      routesExport: "routes",
      values: [],
      resultFile,
    }));
    const r = await defaultExec(VITEST_BIN, ["run", "--root", dir, file], { cwd: dir, timeoutMs: 60_000 });
    expect(existsSync(resultFile), r.stderr).toBe(true);
    const res = JSON.parse(readFileSync(resultFile, "utf8"));
    expect(res.instrumented).toEqual(["template"]);
    expect(res.blind).toEqual(["doesNotExist"]);
    const out = await runProbes(targetOf(dir), [template], { exec: writeResult(res) });
    expect(out.get(template.id)).toMatchObject({ status: "error" });
    expect(out.get(template.id)!.detail).toContain("doesNotExist");
  }, 60_000);

  it("turns a blind result into error and keeps a hit as reached", async () => {
    const blindRun = await runProbes(targetOf(tempApp("export const routes = {};")), [template], {
      exec: writeResult({ hits: [], calls: 0, instrumented: ["template"], blind: ["doesNotExist"] }),
    });
    expect(blindRun.get(template.id)).toMatchObject({ status: "error", hits: [] });
    expect(blindRun.get(template.id)!.detail).toContain("doesNotExist");
    expect(probeVerdict(template, blindRun.get(template.id), ctx).verdict).toBe("unknown");

    const hitRun = await runProbes(targetOf(tempApp("export const routes = {};")), [template], {
      exec: writeResult({ hits: ["template"], calls: 1, instrumented: ["template"], blind: ["doesNotExist"] }),
    });
    expect(hitRun.get(template.id)).toMatchObject({ status: "reached", hits: ["template"] });
  }, 60_000);

  it("treats a result with no blind list as an error", async () => {
    const out = await runProbes(targetOf(tempApp("export const routes = {};")), [template], {
      exec: writeResult({ hits: [], calls: 0 }),
    });
    expect(out.get(template.id)).toMatchObject({ status: "error" });
    expect(out.get(template.id)!.detail).toContain("template");
    expect(probeVerdict(template, out.get(template.id), ctx).verdict).toBe("unknown");
  }, 60_000);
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
