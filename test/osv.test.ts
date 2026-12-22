import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ContractError } from "../src/contracts.ts";
import { fixedVersionFor, parseOsvScannerJson, runOsvScanner } from "../src/scout/osv.ts";
import { compareVersions } from "../src/util/semver.ts";

const fixture = JSON.parse(readFileSync("test/fixtures/osv/target-app.json", "utf8"));

describe("parseOsvScannerJson", () => {
  const { findings, skipped } = parseOsvScannerJson(fixture);

  it("returns one finding per npm advisory and skips other ecosystems", () => {
    expect(findings.map((f) => f.finding.id)).toEqual(["GHSA-35jh-r3h4-6jhm", "GHSA-r5fr-rjxr-66jc", "GHSA-xvch-5gv4-984h"]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatch(/GO-2021-0053/);
  });

  it("fills package, aliases, CWE, fixed version and severity", () => {
    const [a, b, c] = findings;
    expect(a!.finding.package).toEqual({ ecosystem: "npm", name: "lodash", version: "4.17.20" });
    expect(a!.finding.aliases).toEqual(["CVE-2021-23337"]);
    expect(a!.finding.rule).toBe("CWE-77");
    expect(a!.finding.fixedVersion).toBe("4.17.21");
    expect(a!.finding.severity).toBe("7.2");
    expect(b!.finding.fixedVersion).toBe("4.18.0");
    expect(b!.finding.severity).toBe("UNKNOWN");
    expect(c!.finding.fixedVersion).toBe("1.2.6");
  });

  it("keeps dependency groups for the fast path", () => {
    expect(findings[2]!.dependencyGroups).toEqual(["dev"]);
    expect(findings[0]!.dependencyGroups).toEqual([]);
  });

  it("does not duplicate a finding listed twice", () => {
    const doubled = structuredClone(fixture);
    doubled.results[0].packages.push(doubled.results[0].packages[0]);
    expect(parseOsvScannerJson(doubled).findings).toHaveLength(3);
  });

  it("fails the step on output that is not OSV-Scanner JSON", () => {
    expect(() => parseOsvScannerJson({ vulns: [] })).toThrow(ContractError);
  });
});

describe("fixedVersionFor", () => {
  it("picks the smallest fix above the installed version", () => {
    const minimist = fixture.results[0].packages[1].vulnerabilities[0];
    expect(fixedVersionFor(minimist, "minimist", "0.1.0")).toBe("0.2.4");
    expect(fixedVersionFor(minimist, "minimist", "1.2.5")).toBe("1.2.6");
    expect(fixedVersionFor(minimist, "minimist", "1.2.8")).toBeNull();
  });
});

describe("semver", () => {
  it("orders releases and pre-releases", () => {
    expect(compareVersions("4.18.0", "4.17.21")).toBe(1);
    expect(compareVersions("4.18.0-rc.1", "4.18.0")).toBe(-1);
    expect(compareVersions("1.2.6", "1.2.6")).toBe(0);
    expect(() => compareVersions("latest", "1.0.0")).toThrow();
  });
});

describe("runOsvScanner", () => {
  it("reports a missing binary clearly", () => {
    expect(() => runOsvScanner(".", "osv-scanner-not-installed")).toThrow(/could not run/);
  });

  it("scans git-ignored folders, because fix worktrees live under wt/", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-osv-"));
    const bin = join(dir, "fake-osv-scanner");
    // Like the real scanner on an ignored folder: exit 128 unless --no-ignore is given.
    writeFileSync(bin, `#!/bin/sh\ncase " $* " in *" --no-ignore "*) echo '{"results":[]}' ;; *) echo "No package sources found" >&2; exit 128 ;; esac\n`, { mode: 0o755 });
    expect(runOsvScanner("wt/x/target-app", bin)).toEqual({ findings: [], skipped: [] });
  });
});
