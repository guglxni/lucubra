/**
 * in-toto Statement v1 with the Lucubra assessment predicate (DESIGN section 4).
 */
import { z } from "zod";
import { FixResult, FixedEvidence, OracleVerdict, RungResult, VexJustification } from "../contracts.ts";
import { canonicalJson } from "./canonical.ts";
import { IN_TOTO_PAYLOAD_TYPE, signEnvelope, type Envelope } from "./dsse.ts";
import type { KeyObject } from "node:crypto";

export const STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const ASSESSMENT_PREDICATE = "https://github.com/guglxni/lucubra/predicates/assessment/v0.1";

export const StatementId = z.string().regex(/^lc-stmt:[^:]+:[a-f0-9]{7,40}$/, "expected lc-stmt:<id>:<sha>");

const Subject = z.object({
  name: z.string().min(1),
  digest: z.union([
    z.object({ gitCommit: z.string().regex(/^[a-f0-9]{40}$/) }).strict(),
    z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  ]),
});

export const AssessmentPredicate = z
  .object({
    kind: z.enum(["assessment", "fix", "withdrawal"]),
    statementId: StatementId,
    finding: z.object({
      source: z.enum(["osv", "sonarqube"]),
      id: z.string().min(1),
      rule: z.string().optional(),
      severity: z.string().optional(),
      aliases: z.array(z.string()).optional(),
      package: z.object({ name: z.string().min(1), version: z.string().min(1) }).optional(),
    }),
    decision: z.enum(["not_affected", "affected", "fixed", "under_investigation", "merged", "refused", "deferred", "withdrawn"]),
    justification: VexJustification.optional(),
    impactStatement: z.string().optional(),
    oracles: z.array(OracleVerdict.pick({ oracle: true, kind: true, verdict: true, evidenceRef: true, observedAt: true })).default([]),
    /** Non-oracle evidence, for example the scanner and lockfile check behind a fixed assessment. */
    evidence: z.array(FixedEvidence).default([]),
    promotion: z
      .object({
        contract: z.literal("lc-vex-v1"),
        quorumMet: z.boolean(),
        refuted: z.boolean(),
        freshUntil: z.iso.datetime({ offset: true }),
      })
      .optional(),
    ladder: z.array(RungResult.omit({ detail: true })).optional(),
    pullRequest: z.number().int().positive().optional(),
    supersedes: StatementId.optional(),
    replacedBy: StatementId.optional(),
    reason: z.string().optional(),
    agent: z.object({ tirionSessionId: FixResult.shape.tirionSessionId, usd: z.number().nonnegative() }).optional(),
    run: z.object({ omegaRunId: z.string(), step: z.string(), idempotencyKey: z.string() }).optional(),
  })
  .superRefine((p, ctx) => {
    if (p.decision === "not_affected") {
      if (!p.justification) ctx.addIssue({ code: "custom", message: "not_affected needs a justification", path: ["justification"] });
      if (p.oracles.length === 0) ctx.addIssue({ code: "custom", message: "not_affected needs evidence", path: ["oracles"] });
    }
    if (p.kind === "withdrawal" && (!p.supersedes || !p.replacedBy || !p.reason)) {
      ctx.addIssue({ code: "custom", message: "a withdrawal names supersedes, replacedBy and reason", path: ["kind"] });
    }
    if (p.kind === "assessment" && p.decision === "fixed") {
      if (!p.supersedes) ctx.addIssue({ code: "custom", message: "a fixed assessment supersedes the affected answer", path: ["supersedes"] });
      if (p.evidence.length === 0) ctx.addIssue({ code: "custom", message: "a fixed assessment needs evidence", path: ["evidence"] });
    }
  });

export const Statement = z.object({
  _type: z.literal(STATEMENT_TYPE),
  subject: z.array(Subject).min(1),
  predicateType: z.literal(ASSESSMENT_PREDICATE),
  predicate: AssessmentPredicate,
});

export type AssessmentPredicate = z.infer<typeof AssessmentPredicate>;
export type Statement = z.infer<typeof Statement>;

export function statementId(findingId: string, baseSha: string): string {
  return StatementId.parse(`lc-stmt:${findingId}:${baseSha.slice(0, 7)}`);
}

export function buildStatement(repoUrl: string, commit: string, predicate: z.input<typeof AssessmentPredicate>, ref = "refs/heads/main"): Statement {
  return Statement.parse({
    _type: STATEMENT_TYPE,
    subject: [{ name: `git+${repoUrl}@${ref}`, digest: { gitCommit: commit } }],
    predicateType: ASSESSMENT_PREDICATE,
    predicate,
  });
}

/** Serialise canonically and sign as a DSSE envelope. */
export function signStatement(statement: Statement, privateKey: KeyObject): Envelope {
  const body = Buffer.from(canonicalJson(Statement.parse(statement)), "utf8");
  return signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, privateKey);
}
