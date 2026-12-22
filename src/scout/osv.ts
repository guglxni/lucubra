/**
 * OSV-Scanner v2 JSON output to Finding[] (T-010).
 * Output shape: google/osv-scanner pkg/models/results.go (v2.8.0).
 */
import { spawnSync } from "node:child_process";
import { z } from "zod";
import { Finding, parseHandOff } from "../contracts.ts";
import { compareVersions, parseVersion } from "../util/semver.ts";
import { systemBin } from "../util/bin.ts";

const OsvEvent = z.object({ introduced: z.string().optional(), fixed: z.string().optional(), last_affected: z.string().optional() }).passthrough();

const OsvVulnerability = z
  .object({
    id: z.string(),
    aliases: z.array(z.string()).optional(),
    summary: z.string().optional(),
    affected: z
      .array(
        z
          .object({
            package: z.object({ ecosystem: z.string(), name: z.string() }).passthrough().optional(),
            ranges: z.array(z.object({ type: z.string(), events: z.array(OsvEvent) }).passthrough()).optional(),
            ecosystem_specific: z.record(z.string(), z.unknown()).optional(),
          })
          .passthrough(),
      )
      .optional(),
    database_specific: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const OsvScannerOutput = z
  .object({
    results: z.array(
      z
        .object({
          source: z.object({ path: z.string(), type: z.string() }).passthrough(),
          packages: z.array(
            z
              .object({
                package: z.object({ name: z.string(), version: z.string(), ecosystem: z.string() }).passthrough(),
                dependency_groups: z.array(z.string()).optional(),
                vulnerabilities: z.array(OsvVulnerability).optional(),
                groups: z
                  .array(z.object({ ids: z.array(z.string()), aliases: z.array(z.string()).optional(), max_severity: z.string().optional() }).passthrough())
                  .optional(),
              })
              .passthrough(),
          ),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export type OsvVulnerability = z.infer<typeof OsvVulnerability>;

/** A finding plus the scanner context that triage needs. */
export interface ScoutFinding {
  finding: Finding;
  dependencyGroups: string[];
  sourcePath: string;
  cweIds: string[];
  summary: string;
}

/** Smallest fixed version above the installed one, across the record's ranges for this package. */
export function fixedVersionFor(vuln: OsvVulnerability, pkgName: string, installed: string): string | null {
  const fixes: string[] = [];
  for (const a of vuln.affected ?? []) {
    if (a.package && a.package.name !== pkgName) continue;
    for (const r of a.ranges ?? []) {
      for (const e of r.events) if (e.fixed && parseVersion(e.fixed)) fixes.push(e.fixed);
    }
  }
  const above = parseVersion(installed) ? fixes.filter((f) => compareVersions(f, installed) > 0) : fixes;
  above.sort(compareVersions);
  return above[0] ?? null;
}

function cweIdsOf(vuln: OsvVulnerability): string[] {
  const raw = vuln.database_specific?.["cwe_ids"];
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function severityOf(vuln: OsvVulnerability, groupScore: string | undefined): string {
  if (groupScore && groupScore.trim() !== "") return groupScore;
  const s = vuln.database_specific?.["severity"];
  return typeof s === "string" ? s : "UNKNOWN";
}

export function parseOsvScannerJson(raw: unknown): { findings: ScoutFinding[]; skipped: string[] } {
  const out = parseHandOff(OsvScannerOutput, raw, "scout.osv");
  const findings: ScoutFinding[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const result of out.results) {
    for (const p of result.packages) {
      const pkg = p.package;
      for (const v of p.vulnerabilities ?? []) {
        if (pkg.ecosystem !== "npm") {
          skipped.push(`${v.id} in ${pkg.ecosystem}/${pkg.name}: only npm is in scope`);
          continue;
        }
        const key = `${v.id}|${pkg.name}@${pkg.version}|${result.source.path}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const group = p.groups?.find((g) => g.ids.includes(v.id));
        const cweIds = cweIdsOf(v);
        const finding = parseHandOff(
          Finding,
          {
            source: "osv",
            id: v.id,
            aliases: v.aliases ?? [],
            rule: cweIds[0],
            severity: severityOf(v, group?.max_severity),
            package: { ecosystem: "npm", name: pkg.name, version: pkg.version },
            fixedVersion: fixedVersionFor(v, pkg.name, pkg.version),
            vulnerableSymbols: [],
          },
          "scout.osv",
        );
        findings.push({ finding, dependencyGroups: p.dependency_groups ?? [], sourcePath: result.source.path, cweIds, summary: v.summary ?? "" });
      }
    }
  }
  return { findings, skipped };
}

/**
 * Run `osv-scanner scan source -r --no-ignore <dir> --format json`. Exit 1 means vulnerabilities were found.
 * --no-ignore matters: fix branches are checked out under wt/, which .gitignore lists, and without the
 * flag the scanner skips the whole worktree and exits 128 with "No package sources found".
 */
export function runOsvScanner(dir: string, bin?: string): { findings: ScoutFinding[]; skipped: string[] } {
  const label = bin ?? "osv-scanner";
  let program: string;
  try {
    program = bin ?? systemBin("osv-scanner");
  } catch (e) {
    throw new Error(`could not run ${label}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const r = spawnSync(program, ["scan", "source", "-r", "--no-ignore", dir, "--format", "json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`could not run ${label}: ${r.error.message}`);
  if (r.status !== 0 && r.status !== 1) throw new Error(`${label} exited ${r.status}: ${r.stderr.slice(0, 500)}`);
  return parseOsvScannerJson(JSON.parse(r.stdout));
}
