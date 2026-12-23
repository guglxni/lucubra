/**
 * Plan a "fixed" answer after a fix is merged.
 *
 * An old "affected" assessment is only closed when tonight's scan of the new
 * commit succeeded, no longer lists that advisory for the same package
 * version, did not skip it, and the parsed package-lock.json no longer holds
 * that exact version in any dependency position, including nested copies and
 * dev-only entries. The plan is pure: the caller builds and signs the
 * assessment and its matching withdrawal.
 */
import { Finding, FixedPlan, PackageLock, type PackageLockDependency } from "../contracts.ts";
import type { FixedPlan as FixedPlanType, PackageLock as PackageLockType } from "../contracts.ts";
import { Statement, statementId } from "../audit/statement.ts";
import { compareVersions } from "../util/semver.ts";

/** The part of tonight's scan that the fixed rule needs. */
export interface FixedTonightFinding {
  id: string;
  /** A Finding's package object, or the package name with a sibling version. */
  package?: string | { name: string; version: string } | null;
  version?: string;
  /** Alias for callers that keep the package name in its own field. */
  packageName?: string;
}

/** Scan state for this commit. `skipped` holds advisory ids or scanner messages. */
export interface FixedScanState {
  succeeded: boolean;
  skipped: readonly string[];
  /** Set when the scan returned no usable result because of an error. */
  error?: string | null;
  /** Explicit marker for the same condition, for callers that have a boolean. */
  emptyBecauseOfError?: boolean;
}

export type LatestFixedStatement = Statement | { statement: Statement; leaf?: number };

export interface FixedPlanInput {
  /** Latest signed statement per finding key, as produced by latestStatements. */
  latest: ReadonlyMap<string, LatestFixedStatement>;
  /** Tonight's findings (id, package name and version). */
  findings: readonly FixedTonightFinding[];
  scan: FixedScanState;
  /** Parsed package-lock.json, or null/undefined when it is missing or unreadable. */
  lock: unknown;
  baseSha: string;
  now: Date;
}

/** One advisory in one version of one package. Matches night.ts. */
export function findingKey(f: { id: string; package?: { name: string; version: string } | null }): string {
  return `${f.id}|${f.package?.name}@${f.package?.version}`;
}

function unwrap(value: LatestFixedStatement): Statement | null {
  const candidate =
    value !== null && typeof value === "object" && "statement" in value
      ? (value as { statement: unknown }).statement
      : value;
  const parsed = Statement.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Index the latest statements by finding key. night.ts also stores id-only
 * keys, so prefer the entry whose key is the full finding key.
 */
function latestByFinding(latest: ReadonlyMap<string, LatestFixedStatement>): Map<string, Statement> {
  const out = new Map<string, { statement: Statement; exact: boolean }>();
  for (const [key, value] of latest) {
    const statement = unwrap(value);
    if (statement === null) continue;
    const finding = statement.predicate.finding;
    if (!finding.package) continue;
    const k = findingKey({ id: finding.id, package: finding.package });
    const prior = out.get(k);
    if (prior === undefined || key === k || !prior.exact) {
      out.set(k, { statement, exact: key === k });
    }
  }
  return new Map([...out].map(([key, value]) => [key, value.statement]));
}

function commitOf(statement: Statement): string | null {
  const digest = statement.subject[0]?.digest;
  return digest !== undefined && "gitCommit" in digest ? digest.gitCommit : null;
}

function sameCommit(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

function skippedAdvisory(skipped: readonly string[], advisoryId: string): boolean {
  return skipped.some((entry) => entry === advisoryId || entry.includes(advisoryId));
}

function tonightPackage(f: FixedTonightFinding): { name: string; version: string } | null {
  if (typeof f.package === "string") {
    return f.version !== undefined ? { name: f.package, version: f.version } : null;
  }
  if (f.package !== null && f.package !== undefined) return f.package;
  if (f.packageName !== undefined && f.version !== undefined) {
    return { name: f.packageName, version: f.version };
  }
  return null;
}

/** The package name an installed path in the lock's packages map represents. */
function packageNameFromLockPath(path: string): string | null {
  const marker = "node_modules/";
  const at = path.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = path.slice(at + marker.length);
  if (rest === "") return null;
  const parts = rest.split("/");
  if (rest.startsWith("@")) {
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? null;
}

function sortVersions(versions: Iterable<string>): string[] {
  return [...versions].sort((a, b) => {
    try {
      return compareVersions(a, b);
    } catch {
      return a < b ? -1 : a > b ? 1 : 0;
    }
  });
}

/** Every installed version of one package, nested copies and dev entries included. */
function installedVersions(lock: PackageLockType, name: string): string[] {
  const versions = new Set<string>();
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (path === "" || packageNameFromLockPath(path) !== name) continue;
    if (typeof entry.version === "string" && entry.version !== "") versions.add(entry.version);
  }
  const walk = (deps: Record<string, PackageLockDependency> | undefined): void => {
    for (const [depName, dep] of Object.entries(deps ?? {})) {
      if (depName === name && typeof dep.version === "string" && dep.version !== "") versions.add(dep.version);
      if (dep.dependencies !== undefined) walk(dep.dependencies);
    }
  };
  walk(lock.dependencies);
  return sortVersions(versions);
}

/** A root dependency or devDependency that still names the exact old version. */
function rootDeclaresVersion(lock: PackageLockType, name: string, version: string): boolean {
  const root = lock.packages?.[""];
  if (root === undefined) return false;
  return [root.dependencies, root.devDependencies, root.optionalDependencies].some(
    (deps) => deps?.[name] === version,
  );
}

/** Keep the old statement id shape, including the package suffix for shared advisory ids. */
function statementIdForCommit(old: Statement, baseSha: string): string {
  const match = /^lc-stmt:(.+):[a-f0-9]{7,40}$/.exec(old.predicate.statementId);
  return statementId(match?.[1] ?? old.predicate.finding.id, baseSha);
}

function planFor(old: Statement, input: FixedPlanInput, versions: string[]): FixedPlanType {
  const predicate = old.predicate;
  const pkg = predicate.finding.package!;
  const installed =
    versions.length === 0
      ? `${pkg.name} is no longer installed (the package is gone)`
      : `${pkg.name} is now installed at ${versions.join(", ")}`;
  const reason =
    `The scan of ${input.baseSha.slice(0, 7)} no longer lists ${predicate.finding.id} for ` +
    `${pkg.name}@${pkg.version}, and package-lock.json no longer holds that version: ${installed}.`;
  const finding = Finding.parse({
    source: predicate.finding.source,
    id: predicate.finding.id,
    aliases: predicate.finding.aliases ?? [],
    ...(predicate.finding.rule !== undefined ? { rule: predicate.finding.rule } : {}),
    severity: predicate.finding.severity ?? "UNKNOWN",
    package: { ecosystem: "npm", name: pkg.name, version: pkg.version },
  });
  const sid = statementIdForCommit(old, input.baseSha);
  const observedAt = input.now.toISOString();
  const evidence = [
    {
      kind: "scan" as const,
      ref: `scan:osv-scanner@${input.baseSha}`,
      observedAt,
      detail: `OSV-Scanner no longer lists ${predicate.finding.id} for ${pkg.name}@${pkg.version} on ${input.baseSha}.`,
    },
    {
      kind: "lockfile" as const,
      ref: `lock:package-lock.json@${input.baseSha}`,
      observedAt,
      detail: `package-lock.json no longer holds ${pkg.name}@${pkg.version}: ${installed}.`,
    },
  ];
  return FixedPlan.parse({
    kind: "assessment",
    decision: "fixed",
    supersedes: predicate.statementId,
    statementId: sid,
    finding,
    reason,
    evidence,
    withdrawal: {
      kind: "withdrawal",
      statementId: sid,
      finding,
      decision: "withdrawn",
      supersedes: predicate.statementId,
      replacedBy: sid,
      reason: `answer changed from affected to fixed: ${reason}`,
    },
  });
}

export function planFixed(input: FixedPlanInput): FixedPlanType[] {
  if (input === null || typeof input !== "object") return [];
  const scan = input.scan;
  if (scan === undefined || scan.succeeded !== true) return [];
  const findings = input.findings ?? [];
  const skipped = scan.skipped ?? [];
  const emptyBecauseOfError =
    findings.length === 0 &&
    (scan.emptyBecauseOfError === true || (typeof scan.error === "string" && scan.error.trim() !== ""));
  if (emptyBecauseOfError) return [];
  if (typeof input.baseSha !== "string" || input.baseSha === "") return [];

  const lock = PackageLock.safeParse(input.lock);
  if (!lock.success) return [];

  const plans: FixedPlanType[] = [];
  for (const old of latestByFinding(input.latest ?? new Map()).values()) {
    const predicate = old.predicate;
    if (predicate.kind !== "assessment" || predicate.decision !== "affected") continue;
    const pkg = predicate.finding.package;
    if (pkg === undefined) continue;
    const oldCommit = commitOf(old);
    if (oldCommit === null || sameCommit(oldCommit, input.baseSha)) continue;
    if (skippedAdvisory(skipped, predicate.finding.id)) continue;

    const sameVersionListed = findings.some((f) => {
      const p = tonightPackage(f);
      return f.id === predicate.finding.id && p !== null && p.name === pkg.name && p.version === pkg.version;
    });
    if (sameVersionListed) continue;

    const otherVersionListed = findings.some((f) => {
      const p = tonightPackage(f);
      return f.id === predicate.finding.id && p !== null && p.name === pkg.name && p.version !== pkg.version;
    });
    if (otherVersionListed) continue;

    const versions = installedVersions(lock.data, pkg.name);
    if (versions.includes(pkg.version) || rootDeclaresVersion(lock.data, pkg.name, pkg.version)) continue;

    plans.push(planFor(old, input, versions));
  }

  return plans.sort((a, b) => findingKey(a.finding).localeCompare(findingKey(b.finding)));
}