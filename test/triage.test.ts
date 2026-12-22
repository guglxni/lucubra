import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Finding, OracleVerdict } from "../src/contracts.ts";
import { cachedText } from "../src/scout/cache.ts";
import { loadEpssForCves, parseEpssApi, parseEpssCsv } from "../src/scout/epss.ts";
import { loadKev, parseKev } from "../src/scout/kev.ts";
import { parseOsvScannerJson } from "../src/scout/osv.ts";
import { fastPath, isDevOnly } from "../src/triage/fastpath.ts";
import { rankFindings, selectWithinBudget, severityScore, type RankInput } from "../src/triage/rank.ts";

const kevRaw = JSON.parse(readFileSync("test/fixtures/kev/known_exploited_vulnerabilities.json", "utf8"));
const epssCsv = readFileSync("test/fixtures/epss/epss_scores.csv", "utf8");
const osv = parseOsvScannerJson(JSON.parse(readFileSync("test/fixtures/osv/target-app.json", "utf8"))).findings;
const BASE = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

describe("KEV", () => {
  it("indexes the catalog by CVE", () => {
    const kev = parseKev(kevRaw);
    expect(kev.size).toBe(2);
    expect(kev.get("CVE-2099-0001")).toEqual({ dateAdded: "2026-12-01", ransomware: true });
    expect(kev.get("CVE-2099-0002")!.ransomware).toBe(false);
  });

  it("rejects a feed without vulnerabilities", () => {
    expect(() => parseKev({ title: "x" })).toThrow();
  });
});

describe("EPSS", () => {
  it("parses the daily CSV with its model line", () => {
    const r = parseEpssCsv(epssCsv);
    expect(r.modelVersion).toBe("v2025.03.14");
    expect(r.scoreDate).toBe("2026-12-18T12:55:00Z");
    expect(r.scores.get("CVE-2021-23337")).toEqual({ epss: 0.02, percentile: 0.8 });
  });

  it("rejects a bad header or row", () => {
    expect(() => parseEpssCsv("cve,score\nCVE-2021-1,0.1")).toThrow(/header/);
    expect(() => parseEpssCsv("cve,epss,percentile\nCVE-2021-1,1.5,0.2")).toThrow(/bad EPSS row/);
  });

  it("parses the API JSON, where numbers arrive as strings", () => {
    const m = parseEpssApi({ status: "OK", data: [{ cve: "CVE-2021-23337", epss: "0.02", percentile: "0.8", date: "2026-12-18" }] });
    expect(m.get("CVE-2021-23337")!.epss).toBe(0.02);
  });
});

describe("feed cache", () => {
  it("fetches once per day and reuses the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lucubra-cache-"));
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return JSON.stringify(kevRaw);
    };
    await loadKev(dir, "2026-12-18", fetcher);
    await loadKev(dir, "2026-12-18", fetcher);
    expect(calls).toBe(1);
    expect(existsSync(join(dir, "kev.json-2026-12-18"))).toBe(true);
    await cachedText(dir, "kev.json", "u", "2026-12-19", fetcher);
    expect(calls).toBe(2);
  });

  it("asks the EPSS API once for a sorted, de-duplicated CVE list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lucubra-cache-"));
    const urls: string[] = [];
    const fetcher = async (u: string) => {
      urls.push(u);
      return JSON.stringify({ status: "OK", data: [] });
    };
    await loadEpssForCves(["CVE-2026-4800", "GHSA-x", "CVE-2021-23337", "CVE-2026-4800"], dir, "2026-12-18", fetcher);
    expect(urls).toEqual(["https://api.first.org/data/v1/epss?cve=CVE-2021-23337,CVE-2026-4800"]);
    expect(await loadEpssForCves(["GHSA-only"], dir, "2026-12-18", fetcher)).toEqual(new Map());
  });
});

describe("rank", () => {
  const kev = parseKev(kevRaw);
  const epss = parseEpssCsv(epssCsv).scores;
  const kevFinding = Finding.parse({ source: "osv", id: "GHSA-kev", aliases: ["CVE-2099-0001"], severity: "LOW" });

  it("puts KEV first, then EPSS per dollar, with the fast path ahead of paid work", () => {
    const items: RankInput[] = [
      { finding: osv[0]!.finding, path: "assess" }, // EPSS 0.02 / 0.6
      { finding: osv[1]!.finding, path: "assess" }, // EPSS 0.005 / 0.6
      { finding: osv[2]!.finding, path: "fastpath" }, // dev-only, cost 0
      { finding: kevFinding, path: "fix" }, // KEV
    ];
    const ranked = rankFindings(items, kev, epss);
    expect(ranked.map((r) => r.finding.id)).toEqual(["GHSA-kev", "GHSA-xvch-5gv4-984h", "GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc"]);
    expect(ranked[0]!.reasons[0]).toBe("in CISA KEV");
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
  });

  it("uses EPSS per dollar, so a cheap low score can beat an expensive high one", () => {
    const items: RankInput[] = [
      { finding: osv[0]!.finding, path: "fix", costUsd: 2 }, // 0.02 / 2 = 0.01
      { finding: osv[1]!.finding, path: "assess", costUsd: 0.25 }, // 0.005 / 0.25 = 0.02
    ];
    expect(rankFindings(items, kev, epss).map((r) => r.finding.id)).toEqual(["GHSA-r5fr-rjxr-66jc", "GHSA-35jh-r3h4-6jhm"]);
  });

  it("reads severity scores and words", () => {
    expect(severityScore("7.2")).toBe(7.2);
    expect(severityScore("HIGH")).toBe(7.5);
    expect(severityScore("UNKNOWN")).toBe(0);
    expect(severityScore("")).toBe(0);
  });

  it("selects within budget and keeps the free items", () => {
    const items: RankInput[] = [
      { finding: osv[2]!.finding, path: "fastpath" },
      { finding: osv[0]!.finding, path: "assess", costUsd: 0.6 },
      { finding: osv[1]!.finding, path: "assess", costUsd: 0.6 },
    ];
    const picked = selectWithinBudget(rankFindings(items, kev, epss), 1);
    expect(picked.map((p) => p.finding.id)).toEqual(["GHSA-xvch-5gv4-984h", "GHSA-35jh-r3h4-6jhm"]);
  });

  it("falls back to the single most valuable item when greedy does worse", () => {
    const cheap = Finding.parse({ source: "osv", id: "GHSA-cheap", severity: "LOW", epss: 0.01 });
    const big = Finding.parse({ source: "osv", id: "GHSA-big", severity: "LOW", epss: 0.5 });
    const ranked = rankFindings([{ finding: cheap, path: "assess", costUsd: 0.01 }, { finding: big, path: "fix", costUsd: 1 }], kev, epss);
    expect(ranked[0]!.finding.id).toBe("GHSA-cheap");
    expect(selectWithinBudget(ranked, 1).map((p) => p.finding.id)).toEqual(["GHSA-big"]);
  });
});

describe("fast path", () => {
  const now = new Date("2026-12-21T02:00:00Z");

  it("sends the seeded dev-only advisory down the fast path with evidence", () => {
    const r = fastPath(osv[2]!, { baseSha: BASE, now });
    expect(r).not.toBeNull();
    expect(r!.justification).toBe("component_not_present");
    expect(OracleVerdict.parse(r!.verdict).oracle).toBe("fastpath");
    expect(r!.verdict.detail).toMatch(/dev dependency group/);
    const local = fastPath({ ...osv[2]!, sourcePath: "/home/me/app/package-lock.json" }, { baseSha: BASE, now, root: "/home/me/app" });
    expect(local!.verdict.detail).toContain("group of package-lock.json;");
    expect(local!.verdict.evidenceRef).toBe("package-lock.json");
  });

  it("leaves production packages alone unless the bundle lacks them", () => {
    expect(fastPath(osv[0]!, { baseSha: BASE, now })).toBeNull();
    expect(fastPath(osv[0]!, { baseSha: BASE, now, bundledPackages: new Set(["lodash"]) })).toBeNull();
    const r = fastPath(osv[0]!, { baseSha: BASE, now, bundledPackages: new Set(["express"]), bundleEvidence: "dist/meta.json" });
    expect(r!.verdict.detail).toMatch(/not in the production bundle/);
    expect(r!.verdict.evidenceRef).toBe("dist/meta.json");
  });

  it("treats a package that is both dev and prod as shipped", () => {
    expect(isDevOnly(["dev"])).toBe(true);
    expect(isDevOnly(["dev", "optional"])).toBe(true);
    expect(isDevOnly(["dev", "prod"])).toBe(false);
    expect(isDevOnly([])).toBe(false);
  });
});
