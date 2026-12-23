import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPublicKey } from "../src/audit/dsse.ts";
import { EvidenceLog } from "../src/audit/log.ts";
import { AssessmentPredicate, Statement, buildStatement, signStatement, statementId } from "../src/audit/statement.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { FixedPlan, type Finding } from "../src/contracts.ts";
import type { FixedPlan as FixedPlanType } from "../src/contracts.ts";
import { findingKey, planFixed, type FixedPlanInput } from "../src/vex/fixed.ts";
import { buildVexDocument, buildVexStatement, checkLucubraRules, parseStatusNotes } from "../src/vex/openvex.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const REPO = "https://github.com/guglxni/lucubra-target";
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);
const NOW = new Date("2026-12-23T12:00:00.000Z");

function affectedStatement(opts: { id?: string; name?: string; version?: string; commit?: string; sid?: string } = {}): Statement {
  const id = opts.id ?? "GHSA-test";
  const name = opts.name ?? "semver";
  const version = opts.version ?? "7.5.1";
  const commit = opts.commit ?? OLD;
  return buildStatement(REPO, commit, {
    kind: "assessment",
    statementId: opts.sid ?? statementId(id, commit),
    finding: {
      source: "osv",
      id,
      aliases: ["CVE-2022-25883"],
      severity: "HIGH",
      package: { name, version },
    },
    decision: "affected",
    reason: `Upgrade ${name} to 7.5.2 or later.`,
    oracles: [
      {
        oracle: "jelly",
        kind: "static_analysis",
        verdict: "reachable",
        evidenceRef: `jelly:sha256:${"a".repeat(64)}`,
        observedAt: "2026-12-22T19:30:00.000Z",
      },
    ],
  });
}

function answerWith(decision: "not_affected" | "under_investigation"): Statement {
  return buildStatement(REPO, OLD, {
    kind: "assessment",
    statementId: statementId("GHSA-test", OLD),
    finding: {
      source: "osv",
      id: "GHSA-test",
      severity: "HIGH",
      package: { name: "semver", version: "7.5.1" },
    },
    decision,
    ...(decision === "not_affected"
      ? {
          justification: "vulnerable_code_not_in_execute_path" as const,
          impactStatement: "The app never calls the vulnerable function.",
          oracles: [
            {
              oracle: "jelly" as const,
              kind: "static_analysis" as const,
              verdict: "not_reachable" as const,
              evidenceRef: "jelly:sha256:abc",
              observedAt: "2026-12-22T19:30:00.000Z",
            },
          ],
        }
      : {}),
  });
}

function latestOf(...statements: Statement[]): Map<string, Statement> {
  const out = new Map<string, Statement>();
  for (const statement of statements) {
    const finding = statement.predicate.finding;
    if (finding.package) out.set(findingKey({ id: finding.id, package: finding.package }), statement);
  }
  return out;
}

function lockWith(
  entries: Record<string, { version: string; dev?: boolean }>,
  root: Record<string, unknown> = {},
): unknown {
  const packages: Record<string, unknown> = {
    "": { name: "app", version: "1.0.0", ...root },
  };
  for (const [path, entry] of Object.entries(entries)) packages[path] = entry;
  return { lockfileVersion: 3, packages };
}

function makeInput(over: Partial<FixedPlanInput> = {}): FixedPlanInput {
  return {
    latest: latestOf(affectedStatement()),
    findings: [],
    scan: { succeeded: true, skipped: [] },
    lock: lockWith({ "node_modules/semver": { version: "7.5.2" } }),
    baseSha: NEW,
    now: NOW,
    ...over,
  };
}

function findingRefOf(finding: Finding) {
  return {
    source: finding.source,
    id: finding.id,
    aliases: finding.aliases,
    ...(finding.rule !== undefined ? { rule: finding.rule } : {}),
    severity: finding.severity,
    ...(finding.package
      ? { package: { name: finding.package.name, version: finding.package.version } }
      : {}),
  };
}

function fixedStatement(plan: FixedPlanType, commit = NEW): Statement {
  return buildStatement(REPO, commit, {
    kind: "assessment",
    statementId: plan.statementId,
    finding: findingRefOf(plan.finding),
    decision: "fixed",
    supersedes: plan.supersedes,
    reason: plan.reason,
    evidence: plan.evidence,
  });
}

describe("planFixed", () => {
  it("plans fixed when the scan and lock show the vulnerable version is gone", () => {
    const old = affectedStatement();
    const plans = planFixed(makeInput({ latest: latestOf(old) }));
    expect(plans).toHaveLength(1);
    const plan = plans[0]!;
    expect(plan).toMatchObject({
      kind: "assessment",
      decision: "fixed",
      supersedes: old.predicate.statementId,
      statementId: statementId("GHSA-test", NEW),
    });
    expect(plan.finding).toMatchObject({ id: "GHSA-test", package: { name: "semver", version: "7.5.1" } });
    expect(plan.reason).toContain("7.5.2");
    expect(plan.evidence.map((e) => e.ref)).toEqual([
      `scan:osv-scanner@${NEW}`,
      `lock:package-lock.json@${NEW}`,
    ]);
    expect(plan.evidence.map((e) => e.kind)).toEqual(["scan", "lockfile"]);
    expect(plan.evidence.every((e) => e.observedAt === NOW.toISOString())).toBe(true);
    expect(plan.withdrawal).toMatchObject({
      kind: "withdrawal",
      decision: "withdrawn",
      statementId: plan.statementId,
      supersedes: old.predicate.statementId,
      replacedBy: plan.statementId,
    });
    expect(FixedPlan.parse(plan)).toEqual(plan);
  });

  it("plans fixed when the package is gone from the lock file", () => {
    const plans = planFixed(makeInput({ lock: lockWith({}) }));
    expect(plans).toHaveLength(1);
    expect(plans[0]!.reason).toMatch(/no longer installed/);
    expect(plans[0]!.reason).toMatch(/gone/);
  });

  it("never plans fixed when the scan failed", () => {
    expect(planFixed(makeInput({ scan: { succeeded: false, skipped: [] } }))).toEqual([]);
  });

  it("never plans fixed when the scan was empty because of an error", () => {
    expect(
      planFixed(makeInput({ scan: { succeeded: true, skipped: [], error: "osv-scanner timed out" } })),
    ).toEqual([]);
    expect(
      planFixed(makeInput({ scan: { succeeded: true, skipped: [], emptyBecauseOfError: true } })),
    ).toEqual([]);
  });

  it("never plans fixed when the scanner skipped the advisory", () => {
    expect(
      planFixed(
        makeInput({
          scan: { succeeded: true, skipped: ["GHSA-test in npm/semver: only npm is in scope"] },
        }),
      ),
    ).toEqual([]);
  });

  it("never plans fixed while tonight still lists the advisory for that package and version", () => {
    expect(
      planFixed(
        makeInput({ findings: [{ id: "GHSA-test", package: { name: "semver", version: "7.5.1" } }] }),
      ),
    ).toEqual([]);
    expect(
      planFixed(
        makeInput({ findings: [{ id: "GHSA-test", package: "semver", version: "7.5.1" }] }),
      ),
    ).toEqual([]);
  });

  it("never plans fixed when another version of the package is still listed with the same advisory", () => {
    expect(
      planFixed(
        makeInput({
          findings: [{ id: "GHSA-test", package: { name: "semver", version: "7.5.2" } }],
          lock: lockWith({ "node_modules/semver": { version: "7.5.2" } }),
        }),
      ),
    ).toEqual([]);
  });

  it("never plans fixed when the lock file is missing", () => {
    expect(planFixed(makeInput({ lock: null }))).toEqual([]);
    expect(planFixed(makeInput({ lock: undefined }))).toEqual([]);
  });

  it("never plans fixed when the lock file is unreadable", () => {
    expect(planFixed(makeInput({ lock: { lockfileVersion: 3, packages: "not a map" } }))).toEqual([]);
    expect(planFixed(makeInput({ lock: {} }))).toEqual([]);
  });

  it("never plans fixed while the exact version remains in a nested copy", () => {
    expect(
      planFixed(
        makeInput({
          lock: lockWith({
            "node_modules/semver": { version: "7.5.2" },
            "node_modules/other/node_modules/semver": { version: "7.5.1" },
          }),
        }),
      ),
    ).toEqual([]);
  });

  it("never plans fixed while the exact version remains in a dev-only position", () => {
    expect(
      planFixed(
        makeInput({
          lock: lockWith({ "node_modules/semver": { version: "7.5.1", dev: true } }),
        }),
      ),
    ).toEqual([]);
    expect(
      planFixed(
        makeInput({
          lock: lockWith(
            { "node_modules/semver": { version: "7.5.2" } },
            { devDependencies: { semver: "7.5.1" } },
          ),
        }),
      ),
    ).toEqual([]);
  });

  it("never plans fixed for a not_affected answer", () => {
    const old = answerWith("not_affected");
    expect(planFixed(makeInput({ latest: latestOf(old) }))).toEqual([]);
  });

  it("never plans fixed for an under_investigation answer", () => {
    const old = answerWith("under_investigation");
    expect(planFixed(makeInput({ latest: latestOf(old) }))).toEqual([]);
  });

  it("never plans fixed for an affected answer on this same commit", () => {
    const old = affectedStatement({ commit: NEW });
    expect(planFixed(makeInput({ latest: latestOf(old) }))).toEqual([]);
  });

  it("plans once: after the fixed statement exists, a second call plans nothing", () => {
    const old = affectedStatement();
    const first = planFixed(makeInput({ latest: latestOf(old) }));
    expect(first).toHaveLength(1);
    const latest = latestOf(fixedStatement(first[0]!));
    expect(planFixed(makeInput({ latest }))).toEqual([]);
  });

  it("builds a feed entry with status fixed for the new commit", () => {
    const plan = planFixed(makeInput())[0]!;
    const statement = buildVexStatement({
      statementId: plan.statementId,
      finding: plan.finding,
      product: `pkg:github/guglxni/lucubra-target@${NEW.slice(0, 7)}`,
      status: plan.decision,
      assessedAt: NOW.toISOString(),
      notes: { evidence: [], receiptLeaf: 3, supersedes: plan.supersedes },
      evidence: plan.evidence,
    });
    expect(statement.status).toBe("fixed");
    expect(statement.products[0]!["@id"]).toBe(`pkg:github/guglxni/lucubra-target@${NEW.slice(0, 7)}`);
    expect(parseStatusNotes(statement.status_notes!)?.evidence).toEqual(plan.evidence.map((e) => e.ref));
    const doc = buildVexDocument([statement], {
      id: "https://github.com/guglxni/lucubra/vex/lucubra.openvex.json#2026-12-23",
      author: "Lucubra <lucubra@users.noreply.github.com>",
      publishedAt: "2026-12-23T13:00:00.000Z",
      version: 2,
    });
    expect(checkLucubraRules(doc)).toEqual([]);
  });

  it("signs a fixed assessment and its matching withdrawal that verify", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const root = mkdtempSync(join(tmpdir(), "lc-fixed-"));
    const old = affectedStatement();
    const plan = planFixed(makeInput({ latest: latestOf(old) }))[0]!;
    const log = new EvidenceLog(root);
    log.append(signStatement(old, privateKey));
    log.append(signStatement(fixedStatement(plan), privateKey));
    log.append(
      signStatement(
        buildStatement(REPO, NEW, {
          kind: "withdrawal",
          statementId: plan.withdrawal.statementId,
          finding: findingRefOf(plan.withdrawal.finding),
          decision: "withdrawn",
          supersedes: plan.withdrawal.supersedes,
          replacedBy: plan.withdrawal.replacedBy,
          reason: plan.withdrawal.reason,
        }),
        privateKey,
      ),
    );
    log.writeTreeHead(privateKey, NOW);
    const report = verifyLog(root, [publicKey]);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("requires evidence and supersedes on a fixed assessment", () => {
    const base = {
      kind: "assessment",
      statementId: statementId("GHSA-test", NEW),
      finding: { source: "osv", id: "GHSA-test" },
      decision: "fixed",
    };
    expect(AssessmentPredicate.safeParse(base).success).toBe(false);
    expect(
      AssessmentPredicate.safeParse({
        ...base,
        supersedes: statementId("GHSA-test", OLD),
        evidence: [
        {
          kind: "scan",
          ref: `scan:osv-scanner@${NEW}`,
          observedAt: NOW.toISOString(),
          detail: "OSV-Scanner no longer lists GHSA-test for semver@7.5.1.",
        },
      ],
      }).success,
    ).toBe(true);
  });

  it("keeps a published night log valid", () => {
    const publicKey = loadPublicKey(readFileSync(join(ROOT, "keys", "lucubra.pub"), "utf8"));
    const report = verifyLog(join(ROOT, "nights", "2026-12-22-unattended"), [publicKey]);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
  });
});