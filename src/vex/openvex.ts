/**
 * OpenVEX v0.2.0 documents with Lucubra's evidence rules (DESIGN section 3,
 * openvex/spec OPENVEX-SPEC.md). Field names follow the spec exactly.
 */
import { z } from "zod";
import { VexJustification, VexStatus, type Finding, type FixedEvidence } from "../contracts.ts";
import { StatementId } from "../audit/statement.ts";

export const OPENVEX_CONTEXT = "https://openvex.dev/ns/v0.2.0";

const IsoTime = z.iso.datetime({ offset: true });

export const VexStatement = z.object({
  "@id": StatementId,
  vulnerability: z.object({ name: z.string().min(1), aliases: z.array(z.string()).optional() }),
  timestamp: IsoTime,
  products: z
    .array(
      z.object({
        "@id": z.string().startsWith("pkg:"),
        subcomponents: z.array(z.object({ "@id": z.string().startsWith("pkg:") })).optional(),
      }),
    )
    .min(1),
  status: VexStatus,
  justification: VexJustification.optional(),
  impact_statement: z.string().optional(),
  action_statement: z.string().optional(),
  action_statement_timestamp: IsoTime.optional(),
  status_notes: z.string().optional(),
});

export const VexDocument = z.object({
  "@context": z.literal(OPENVEX_CONTEXT),
  "@id": z.string().min(1),
  author: z.string().min(1),
  timestamp: IsoTime,
  version: z.number().int().positive(),
  statements: z.array(VexStatement),
});

export type VexStatement = z.infer<typeof VexStatement>;
export type VexDocument = z.infer<typeof VexDocument>;

/** Evidence carried in status_notes; the spec has no evidence field. */
export interface StatusNotes {
  evidence: string[];
  receiptLeaf: number | null;
  supersedes: string | null;
}

export function formatStatusNotes(n: StatusNotes): string {
  const ev = n.evidence.length ? n.evidence.join(", ") : "none";
  const leaf = n.receiptLeaf === null ? "none" : String(n.receiptLeaf).padStart(6, "0");
  return `evidence: ${ev}; receipt leaf ${leaf}; supersedes ${n.supersedes ?? "none"}`;
}

export function parseStatusNotes(s: string): StatusNotes | null {
  const m = /^evidence: (.*); receipt leaf (\d{6}|none); supersedes (\S+)$/.exec(s);
  if (!m) return null;
  return {
    evidence: m[1] === "none" ? [] : m[1]!.split(", ").filter(Boolean),
    receiptLeaf: m[2] === "none" ? null : Number(m[2]),
    supersedes: m[3] === "none" ? null : m[3]!,
  };
}

export interface StatementInput {
  statementId: string;
  finding: Finding;
  /** pkg:github/<owner>/<repo>@<sha> */
  product: string;
  status: z.infer<typeof VexStatus>;
  justification?: z.infer<typeof VexJustification>;
  impactStatement?: string;
  actionStatement?: string;
  /** Promotion time (assessment time), not publish time. */
  assessedAt: string;
  notes: StatusNotes;
  /** Evidence ids, or fixed evidence records whose refs go into status_notes. Defaults to notes.evidence. */
  evidence?: readonly (string | FixedEvidence)[];
}

export function npmPurl(name: string, version: string): string {
  const encoded = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encoded}@${version}`;
}

export function buildVexStatement(input: StatementInput): VexStatement {
  const pkg = input.finding.package;
  const evidence =
    input.evidence !== undefined
      ? { ...input.notes, evidence: input.evidence.map((e) => (typeof e === "string" ? e : e.ref)) }
      : input.notes;
  const st: VexStatement = {
    "@id": input.statementId,
    vulnerability: { name: input.finding.id, ...(input.finding.aliases.length ? { aliases: input.finding.aliases } : {}) },
    timestamp: input.assessedAt,
    products: [{ "@id": input.product, ...(pkg ? { subcomponents: [{ "@id": npmPurl(pkg.name, pkg.version) }] } : {}) }],
    status: input.status,
    ...(input.justification ? { justification: input.justification } : {}),
    ...(input.impactStatement ? { impact_statement: input.impactStatement } : {}),
    ...(input.actionStatement ? { action_statement: input.actionStatement, action_statement_timestamp: input.assessedAt } : {}),
    status_notes: formatStatusNotes(evidence),
  };
  return VexStatement.parse(st);
}

export function buildVexDocument(statements: VexStatement[], opts: { id: string; author: string; publishedAt: string; version: number }): VexDocument {
  return VexDocument.parse({
    "@context": OPENVEX_CONTEXT,
    "@id": opts.id,
    author: opts.author,
    timestamp: opts.publishedAt,
    version: opts.version,
    statements,
  });
}

/**
 * Lucubra's rules on top of the spec. `knownEvidence`, when given, is the set
 * of evidence ids that resolve to log leaves.
 */
export function checkLucubraRules(doc: VexDocument, knownEvidence?: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of doc.statements) {
    const at = s["@id"];
    if (ids.has(at)) problems.push(`${at}: duplicate statement id`);
    ids.add(at);
    const notes = s.status_notes ? parseStatusNotes(s.status_notes) : null;
    if (!notes) problems.push(`${at}: status_notes missing or not in the evidence format`);
    if (s.status === "not_affected") {
      if (!s.justification) problems.push(`${at}: not_affected needs a justification`);
      if (!s.impact_statement?.trim()) problems.push(`${at}: not_affected needs an impact_statement`);
      if (notes && notes.evidence.length === 0) problems.push(`${at}: not_affected needs evidence`);
      if (notes && notes.receiptLeaf === null) problems.push(`${at}: not_affected needs a receipt leaf`);
    } else if (s.justification) {
      problems.push(`${at}: justification is only for not_affected`);
    }
    if (s.status === "affected" && (!s.action_statement?.trim() || !s.action_statement_timestamp)) {
      problems.push(`${at}: affected needs action_statement and action_statement_timestamp`);
    }
    if (s.status === "fixed") {
      if (notes && notes.evidence.length === 0) problems.push(`${at}: fixed needs evidence`);
      if (notes && notes.supersedes === null) problems.push(`${at}: fixed needs to supersede the affected answer`);
    }
    if (Date.parse(s.timestamp) > Date.parse(doc.timestamp)) problems.push(`${at}: assessed after the document was published`);
    if (knownEvidence && notes) {
      for (const e of notes.evidence) if (!knownEvidence.has(e)) problems.push(`${at}: evidence ${e} does not resolve to a log leaf`);
    }
  }
  return problems;
}

/** Stable serialisation for the published feed. */
export function serializeVex(doc: VexDocument): string {
  return JSON.stringify(VexDocument.parse(doc), null, 2) + "\n";
}
