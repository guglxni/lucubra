import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../src/audit/canonical.ts";
import { Finding } from "../src/contracts.ts";
import { isTaintRule, lineUsesPackage, sonarTaintFromFindings, sonarTaintVerdict } from "../src/oracle/sonar-taint.ts";
import { sonarGateFor, type NightConfig, type NightDeps } from "../src/night.ts";
import {
  fetchOpenIssues,
  issueFile,
  issueLines,
  mapIssuesToFindings,
  parseIssuesPage,
  type SonarFetch,
} from "../src/scout/sonar.ts";
import { sha256Hex } from "../src/verify/artifact.ts";

const page1 = JSON.parse(readFileSync("test/fixtures/sonar/issues-page-1.json", "utf8"));
const page2 = JSON.parse(readFileSync("test/fixtures/sonar/issues-page-2.json", "utf8"));
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const ctx = { baseSha: SHA, now: new Date("2026-12-22T01:00:00Z") };
const lodash = Finding.parse({
  source: "osv",
  id: "GHSA-35jh-r3h4-6jhm",
  aliases: ["CVE-2021-23337"],
  severity: "7.5",
  package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
  fixedVersion: "4.17.21",
});

const pagedFetch: SonarFetch = async (url) => {
  const page = new URL(url).searchParams.get("p");
  return readFileSync(`test/fixtures/sonar/issues-page-${page}.json`, "utf8");
};

function appWith(line42: string, firstLine = "// no import"): string {
  const dir = mkdtempSync(join(tmpdir(), "lc-sonar-"));
  mkdirSync(join(dir, "src"));
  const lines = Array.from({ length: 42 }, (_, i) => `// line ${i + 1}`);
  lines[0] = firstLine;
  lines[41] = line42;
  writeFileSync(join(dir, "src", "routes.ts"), `${lines.join("\n")}\n`);
  writeFileSync(join(dir, "src", "other.ts"), "// 1\n// 2\nconst p = req.query.path;\n");
  return dir;
}

const sonarFindings = () => mapIssuesToFindings(parseIssuesPage(page1).issues, "lucubra-target");

describe("SonarQube issue intake", () => {
  it("parses a page and maps issues to findings with project-relative files", () => {
    const parsed = parseIssuesPage(page1);
    const findings = mapIssuesToFindings(parsed.issues, "lucubra-target");
    expect(findings[0]).toMatchObject({
      source: "sonarqube",
      id: "AY-taint-lodash",
      rule: "jssecurity:S5131",
      severity: "CRITICAL",
      file: "src/routes.ts",
      lines: [42, 42],
    });
    expect(findings[1]).toMatchObject({ id: "AY-bug-util", rule: "javascript:S1234", file: "src/util.ts", lines: [7, 7] });
  });

  it("uses the components list when it has a path, and falls back to the component key", () => {
    const issue = parseIssuesPage(page1).issues[0]!;
    expect(issueFile(issue, "lucubra-target", new Map([["lucubra-target:src/routes.ts", "app/routes.ts"]]))).toBe("app/routes.ts");
    expect(issueFile(issue, "lucubra-target")).toBe("src/routes.ts");
    expect(issueFile({ key: "k", rule: "r", component: "lucubra-target" }, "lucubra-target")).toBeUndefined();
    expect(issueLines({ key: "k", rule: "r", line: 9 })).toEqual([9, 9]);
    expect(issueLines({ key: "k", rule: "r", textRange: { startLine: 4, endLine: 6 } })).toEqual([4, 6]);
    expect(issueLines({ key: "k", rule: "r" })).toBeUndefined();
  });

  it("rejects a response that is not api/issues/search JSON", () => {
    expect(() => parseIssuesPage({ issues: [{ key: "x" }] })).toThrow(/api\/issues\/search/);
    expect(() => parseIssuesPage({ errors: [{ msg: "bad project" }] })).toThrow(/bad project/);
  });
});

describe("SonarQube gate step", () => {
  it("turns an API error into an unknown summary instead of failing the night", async () => {
    const token = "secret-sonar-token";
    const deps = {
      offline: false,
      sonarToken: token,
      sonarFetch: async () => {
        throw new Error(`request failed with ${token}`);
      },
    } as unknown as NightDeps;
    const cfg = { sonar: { projectKey: "p", branch: "main" } } as unknown as NightConfig;
    const result = await sonarGateFor(deps, cfg);
    expect(result).toMatchObject({ ran: false, status: "unknown", openIssues: {} });
    expect(result.detail).toContain("gate request failed");
    expect(result.detail).toContain("open issues request failed");
    expect(result.detail).not.toContain(token);
    expect(result.detail).toContain("[redacted]");
  });
});

describe("SonarQube paging", () => {
  it("fetches every page and hashes the canonical raw responses", async () => {
    const urls: string[] = [];
    const fetchText: SonarFetch = async (url, token) => {
      expect(token).toBe("t");
      urls.push(url);
      return pagedFetch(url, token);
    };
    const result = await fetchOpenIssues({ projectKey: "lucubra-target", branch: "main", token: "t", fetchText, pageSize: 2 });
    expect(result.pages).toBe(2);
    expect(result.issues.map((i) => i.key)).toEqual(["AY-taint-lodash", "AY-bug-util", "AY-taint-other"]);
    expect(result.findings.map((f) => f.id)).toEqual(["AY-taint-lodash", "AY-bug-util", "AY-taint-other"]);
    expect(result.responseSha256).toBe(sha256Hex(canonicalJson([page1, page2])));

    const first = new URL(urls[0]!);
    expect(`${first.origin}${first.pathname}`).toBe("https://sonarcloud.io/api/issues/search");
    expect(first.searchParams.get("componentKeys")).toBe("lucubra-target");
    expect(first.searchParams.get("branch")).toBe("main");
    expect(first.searchParams.get("resolved")).toBe("false");
    expect(first.searchParams.get("ps")).toBe("2");
    expect(urls.map((u) => new URL(u).searchParams.get("p"))).toEqual(["1", "2"]);
  });

  it("fails on invalid JSON, a bad shape or an HTTP error instead of returning an empty list", async () => {
    await expect(fetchOpenIssues({ projectKey: "p", token: "t", fetchText: async () => "<html>" })).rejects.toThrow(/invalid JSON/);
    await expect(fetchOpenIssues({ projectKey: "p", token: "t", fetchText: async () => "{}" })).rejects.toThrow(/api\/issues\/search/);
    await expect(
      fetchOpenIssues({
        projectKey: "p",
        token: "t",
        fetchText: async () => {
          throw new Error("SonarQube returned 401 for https://sonarcloud.io/api/issues/search");
        },
      }),
    ).rejects.toThrow(/401/);
  });

  it("fails rather than silently truncating a partial page sequence", async () => {
    const truncated: SonarFetch = async () => JSON.stringify({ paging: { pageIndex: 1, pageSize: 2, total: 5 }, issues: [] });
    await expect(fetchOpenIssues({ projectKey: "p", token: "t", fetchText: truncated, pageSize: 2 })).rejects.toThrow(/stopped early/);
  });
});

describe("SonarQube taint oracle", () => {
  it("recognizes only the jssecurity and tssecurity rule repositories", () => {
    expect(isTaintRule("jssecurity:S5131")).toBe(true);
    expect(isTaintRule("tssecurity:S5883")).toBe(true);
    expect(isTaintRule("javascript:S5131")).toBe(false);
    expect(isTaintRule("typescript:S5883")).toBe(false);
    expect(isTaintRule("java:S3649")).toBe(false);
  });

  it("matches a package name on a line, not inside a longer identifier", () => {
    expect(lineUsesPackage("const rendered = lodash.template(input);", "lodash")).toBe(true);
    expect(lineUsesPackage("const _ = require('lodash');", "lodash")).toBe(true);
    expect(lineUsesPackage("import x from '@scope/pkg';", "@scope/pkg")).toBe(true);
    expect(lineUsesPackage("const x = mylodash.template(input);", "lodash")).toBe(false);
    expect(lineUsesPackage("const x = lodash_extra.template(input);", "lodash")).toBe(false);
    expect(lineUsesPackage("const x = leftPad(input);", "left-pad")).toBe(false);
  });

  it("is reachable when a taint issue sits on a line that calls a curated entry point", () => {
    const dir = appWith("const rendered = _.template(input);", 'import _ from "lodash";');
    const v = sonarTaintFromFindings(lodash, sonarFindings(), {
      ...ctx,
      targetDir: dir,
      responseSha256: "a".repeat(64),
      projectKey: "lucubra-target",
      branch: "main",
    });
    expect(v).toMatchObject({
      oracle: "sonar_taint",
      kind: "static_analysis",
      verdict: "reachable",
      evidenceRef: `sonar:sha256:${"a".repeat(64)}`,
    });
    expect(v.detail).toMatch(/AY-taint-lodash/);
    expect(v.detail).toMatch(/src\/routes\.ts:42/);
  });

  it("follows default, namespace and named imports of the package to the sink line", () => {
    for (const [firstLine, sink] of [
      ['import _ from "lodash";', "const rendered = _.template(input);"],
      ['import * as _ from "lodash";', "const rendered = _.template(input);"],
      ['import { template } from "lodash";', "const rendered = template(input);"],
      ['import { template as t } from "lodash";', "const rendered = t(input);"],
      ['const _ = require("lodash");', "const rendered = _.template(input);"],
      ['const { template } = require("lodash");', "const rendered = template(input);"],
      ['const { template: t } = require("lodash");', "const rendered = t(input);"],
    ] as const) {
      const dir = appWith(sink, firstLine);
      const v = sonarTaintFromFindings(lodash, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "c".repeat(64) });
      expect(v.verdict, `${firstLine} then ${sink}`).toBe("reachable");
    }
  });

  it("finds entry point calls with whitespace around the access and the call", () => {
    for (const [firstLine, sink] of [
      ['import _ from "lodash";', "const rendered = _ . template ( input );"],
      ['import { template } from "lodash";', "const rendered = template ( input );"],
    ] as const) {
      const dir = appWith(sink, firstLine);
      const v = sonarTaintFromFindings(lodash, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "d".repeat(64) });
      expect(v.verdict, `${firstLine} then ${sink}`).toBe("reachable");
    }
  });

  it("finds the file when the SonarQube project root is above the target app", () => {
    const dir = appWith("const rendered = _.template(input);", 'import _ from "lodash";');
    const nested = sonarFindings().map((x) => (x.file ? { ...x, file: `target-app/${x.file}` } : x));
    const opts = { ...ctx, targetDir: dir, responseSha256: "a".repeat(64) };
    expect(sonarTaintFromFindings(lodash, nested, opts).verdict).toBe("unknown");
    expect(sonarTaintFromFindings(lodash, nested, { ...opts, targetPath: "target-app" }).verdict).toBe("reachable");
  });

  it("is unknown for another lodash function on the tainted line", () => {
    const dir = appWith("const owner = _.get(pkg, 'owner.team', 'unassigned');", 'import _ from "lodash";');
    const v = sonarTaintFromFindings(lodash, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "b".repeat(64) });
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/entry point/);
  });

  it("is unknown when only a comment or string mentions a call", () => {
    for (const sink of [
      "// lodash.template(input);",
      'const rendered = "_.template(input)";',
      "const rendered = 'lodash.template(input)';",
    ]) {
      const dir = appWith(sink, 'import _ from "lodash";');
      const v = sonarTaintFromFindings(lodash, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "b".repeat(64) });
      expect(v.verdict, sink).toBe("unknown");
    }
  });

  it("does not treat an import written in a comment as a binding", () => {
    const dir = appWith("const rendered = _.template(input);", '// import _ from "lodash";');
    const v = sonarTaintFromFindings(lodash, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "b".repeat(64) });
    expect(v.verdict).toBe("unknown");
  });

  it("is unknown when the advisory has no curated entry points", () => {
    const uncurated = Finding.parse({
      source: "osv",
      id: "GHSA-zzzz-zzzz-zzzz",
      aliases: [],
      severity: "7.5",
      package: { ecosystem: "npm", name: "lodash", version: "4.17.20" },
    });
    const dir = appWith("const rendered = _.template(input);", 'import _ from "lodash";');
    const v = sonarTaintFromFindings(uncurated, sonarFindings(), { ...ctx, targetDir: dir, responseSha256: "b".repeat(64) });
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/no curated entry points/);
  });

  it("is unknown with a reported-none detail when SonarQube returns no taint issues", () => {
    const onlyBug = sonarFindings().filter((f) => f.rule === "javascript:S1234");
    const v = sonarTaintFromFindings(lodash, onlyBug, { ...ctx, projectKey: "lucubra-target", branch: "main" });
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/SonarQube reported no taint issues for lucubra-target branch main/);
  });

  it("is unknown when the advisory has no package to match", () => {
    const noPackage = Finding.parse({ source: "osv", id: "GHSA-none", severity: "1" });
    const v = sonarTaintFromFindings(noPackage, sonarFindings(), { ...ctx, targetDir: appWith("lodash.template(x)") });
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/no npm package/);
  });

  it("asks without a token when none is set, and is still unknown when SonarQube refuses", async () => {
    const tokens: (string | undefined)[] = [];
    const v = await sonarTaintVerdict(lodash, {
      ...ctx,
      projectKey: "lucubra-target",
      token: "  ",
      fetchText: async (_url, token) => {
        tokens.push(token);
        throw new Error("SonarQube returned 401");
      },
    });
    expect(tokens).toEqual([undefined]);
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/401/);
  });

  it("is unknown with the reason on an API error, and never exposes the token", async () => {
    const token = "secret-token-value";
    const v = await sonarTaintVerdict(lodash, {
      ...ctx,
      projectKey: "lucubra-target",
      token,
      fetchText: async () => {
        throw new Error(`request failed with ${token}`);
      },
    });
    expect(v).toMatchObject({ verdict: "unknown", evidenceRef: "sonar:error" });
    expect(v.detail).not.toContain(token);
    expect(v.detail).toContain("[redacted]");
  });

  it("fetches issues and returns a reachable verdict with a response hash", async () => {
    const dir = appWith("const rendered = _.template(input);", 'import _ from "lodash";');
    const v = await sonarTaintVerdict(lodash, {
      ...ctx,
      projectKey: "lucubra-target",
      branch: "main",
      token: "t",
      targetDir: dir,
      fetchText: pagedFetch,
      pageSize: 2,
    });
    expect(v.verdict).toBe("reachable");
    expect(v.evidenceRef).toBe(`sonar:sha256:${sha256Hex(canonicalJson([page1, page2]))}`);
  });

  it("returns unknown when the API succeeds with no issues", async () => {
    const v = await sonarTaintVerdict(lodash, {
      ...ctx,
      projectKey: "lucubra-target",
      branch: "main",
      token: "t",
      fetchText: async () => JSON.stringify({ paging: { pageIndex: 1, pageSize: 500, total: 0 }, issues: [] }),
    });
    expect(v.verdict).toBe("unknown");
    expect(v.detail).toMatch(/SonarQube reported no taint issues/);
  });
});