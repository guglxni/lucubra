/**
 * Bitemporal belief memory (DESIGN section 9, R-PB-6).
 *
 * The signed EvidenceLog is the source of truth. This module keeps an Omega
 * FileMemoryStore as an index over it: one record per assessment, with a
 * bitemporal envelope so as-of recall can answer what Lucubra believed at a
 * past instant. Supersession closes the old record's intervals through Omega's
 * supersession planner and never deletes it.
 *
 * No embedder is installed and no network or model call is made. Search is
 * keyword only, pinned to the query's own clock.
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { KeyObject } from "node:crypto";
import { z } from "zod";
import {
  FileMemoryStore,
  createBitemporalEnvelope,
  planSupersession,
  readBitemporalEnvelope,
  withBitemporalEnvelope,
  type BitemporalEnvelope,
  type JsonObject,
  type MemoryRecord,
  type MemoryStore,
  type MemoryStoreMutationOptions,
  type TemporalEnvelopeApplyOptions,
} from "@future-agi/omega-memory";
import { VexJustification, VexStatus } from "../contracts.ts";
import { verifyEnvelope } from "../audit/dsse.ts";
import type { EvidenceLog } from "../audit/log.ts";
import { toHex } from "../audit/merkle.ts";
import { Statement } from "../audit/statement.ts";

const BELIEF_METADATA_KEY = "lucubraBelief";
const BELIEF_TAG = "lucubra-belief";
const EPOCH = "1970-01-01T00:00:00.000Z";

const findingTag = (findingId: string) => `lucubra-finding:${findingId}`;
const statementTag = (statementId: string) => `lucubra-statement:${statementId}`;

const Instant = z.union([z.string(), z.date()]);
export type Instant = z.infer<typeof Instant>;

/**
 * One belief to record. `leafHash` is the SHA-256 leaf hash of the signed
 * receipt in the EvidenceLog. `receiptLeaf` and `receiptLeafHash` are accepted
 * as aliases for callers that name the receipt rather than the leaf.
 */
export const BeliefInputSchema = z
  .object({
    statementId: z.string().min(1),
    findingId: z.string().min(1),
    decision: VexStatus,
    justification: VexJustification.optional(),
    baseSha: z.string().min(1),
    reason: z.string().optional(),
    validFrom: Instant.optional(),
    recordedAt: Instant.optional(),
    leafHash: z.string().min(1).optional(),
    receiptLeaf: z.string().min(1).optional(),
    receiptLeafHash: z.string().min(1).optional(),
    leaf: z.string().min(1).optional(),
    product: z.string().min(1).optional(),
  })
  .refine(
    (v) =>
      v.leafHash !== undefined ||
      v.receiptLeaf !== undefined ||
      v.receiptLeafHash !== undefined ||
      v.leaf !== undefined,
    {
    message: "leafHash is required",
    path: ["leafHash"],
  });

export type BeliefInput = z.input<typeof BeliefInputSchema>;

const StoredBelief = z.object({
  statementId: z.string().min(1),
  findingId: z.string().min(1),
  decision: VexStatus,
  justification: VexJustification.optional(),
  baseSha: z.string().min(1),
  reason: z.string(),
  validFrom: z.string(),
  recordedAt: z.string(),
  leafHash: z.string().min(1),
  product: z.string().min(1).optional(),
});
type StoredBelief = z.infer<typeof StoredBelief>;

export interface Belief {
  /** Omega record id. */
  id: string;
  statementId: string;
  findingId: string;
  product?: string;
  decision: z.infer<typeof VexStatus>;
  justification?: z.infer<typeof VexJustification>;
  baseSha: string;
  reason: string;
  validFrom: string;
  validTo?: string;
  recordedAt: string;
  invalidatedAt?: string;
  /** Statement id of the belief that replaced this one. */
  supersededBy?: string;
  /** Statement id this belief replaced. */
  supersedes?: string;
  /** SHA-256 leaf hash of the signed receipt. */
  leafHash: string;
}

export interface BeliefAsOfOptions {
  /**
   * Transaction-time axis. Defaults to `instant`, which is the bitemporal
   * question "what did we believe held at that instant?".
   */
  transactionTime?: Instant;
}

/** The part of an Omega store that can close a bitemporal interval in place. */
interface TemporalMemoryStore extends MemoryStore {
  applyTemporalEnvelope(
    id: string,
    envelope: BitemporalEnvelope,
    opts?: MemoryStoreMutationOptions & TemporalEnvelopeApplyOptions,
  ): Promise<MemoryRecord | undefined>;
}

export interface BeliefMemory extends TemporalMemoryStore {
  /** Absolute path of the on-disk memory document. */
  readonly path: string;
  /** The underlying Omega store, for callers that need raw records. */
  readonly store: TemporalMemoryStore;
  recordBelief(input: BeliefInput): Promise<Belief>;
  beliefAsOf(findingId: string, instant: Instant, options?: BeliefAsOfOptions): Promise<Belief | null>;
  beliefHistory(findingId: string): Promise<Belief[]>;
  rebuildFromLog(log: EvidenceLog, trusted: readonly KeyObject[] | KeyObject): Promise<void>;
  /** FileMemoryStore writes through on every mutation, so closing is a no-op. */
  close(): void;
}

export type BeliefStore = BeliefMemory | TemporalMemoryStore;

function normalizeInstant(value: string | Date, field: string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`${field} is an invalid Date`);
    return value.toISOString();
  }
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new Error(`${field} must be a parseable ISO-8601 timestamp`);
  }
  return value;
}

function resolveStore(beliefs: BeliefStore): TemporalMemoryStore {
  return "store" in beliefs ? beliefs.store : beliefs;
}

function readStored(record: MemoryRecord): StoredBelief | undefined {
  const raw = record.metadata?.[BELIEF_METADATA_KEY];
  if (raw === undefined) return undefined;
  const parsed = StoredBelief.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function toBelief(record: MemoryRecord, stored?: StoredBelief): Belief | undefined {
  const meta = stored ?? readStored(record);
  if (meta === undefined) return undefined;
  const envelope = readBitemporalEnvelope(record.metadata);
  return {
    id: record.id,
    statementId: meta.statementId,
    findingId: meta.findingId,
    ...(meta.product !== undefined ? { product: meta.product } : {}),
    decision: meta.decision,
    ...(meta.justification !== undefined ? { justification: meta.justification } : {}),
    baseSha: meta.baseSha,
    reason: meta.reason,
    validFrom: envelope?.validFrom ?? meta.validFrom,
    ...(envelope?.validTo !== undefined ? { validTo: envelope.validTo } : {}),
    recordedAt: envelope?.recordedAt ?? meta.recordedAt,
    ...(envelope?.invalidatedAt !== undefined ? { invalidatedAt: envelope.invalidatedAt } : {}),
    ...(envelope?.supersededBy !== undefined ? { supersededBy: envelope.supersededBy } : {}),
    ...(envelope?.supersedes !== undefined ? { supersedes: envelope.supersedes } : {}),
    leafHash: meta.leafHash,
  };
}

function compareBeliefs(a: Belief, b: Belief): number {
  const byValid = Date.parse(a.validFrom) - Date.parse(b.validFrom);
  if (byValid !== 0) return byValid;
  const byRecorded = Date.parse(a.recordedAt) - Date.parse(b.recordedAt);
  if (byRecorded !== 0) return byRecorded;
  return a.statementId.localeCompare(b.statementId);
}

function laterInstant(base: string, offsetMs = 1): string {
  return new Date(Date.parse(base) + offsetMs).toISOString();
}

/**
 * Open or create the on-disk belief store.
 *
 * `path` is the memory document. The parent directory is created if needed.
 * Reopening the same path sees every record written before, because
 * FileMemoryStore persists each mutation before it resolves.
 */
export function openBeliefs(path: string): BeliefMemory {
  const resolved = resolve(path);
  const file =
    path.endsWith("/") || (existsSync(resolved) && statSync(resolved).isDirectory())
      ? join(resolved, "beliefs.json")
      : resolved;
  mkdirSync(dirname(file), { recursive: true });
  const store = new FileMemoryStore(file, { embedder: null, readLog: false });
  return {
    path: file,
    store,
    put: (record, opts) => store.put(record, opts),
    search: (query, selection) => store.search(query, selection),
    list: (scope, options) => store.list(scope, options),
    delete: (id, opts) => store.delete(id, opts),
    applyTemporalEnvelope: (id, envelope, opts) => store.applyTemporalEnvelope(id, envelope, opts),
    recordBelief: (input) => recordBelief(store, input),
    beliefAsOf: (findingId, instant, options) => beliefAsOf(store, findingId, instant, options),
    beliefHistory: (findingId) => beliefHistory(store, findingId),
    rebuildFromLog: (log, trusted) => rebuildFromLog(store, log, trusted),
    close: () => {},
  };
}

/**
 * Record what Lucubra believed about one advisory.
 *
 * Recording the same statementId twice is a no-op. A newer statement for the
 * same finding supersedes the current record through Omega's supersession
 * planner: the old record keeps its content and gets validTo, invalidatedAt
 * and supersededBy, and the new record gets supersedes. Nothing is deleted.
 *
 * `recordedAt` defaults to `validFrom` so a single-instant as-of query is
 * meaningful without extra input. Pass it explicitly when the belief was
 * learned later than it started holding.
 */
export async function recordBelief(beliefs: BeliefStore, input: BeliefInput): Promise<Belief> {
  const parsed = BeliefInputSchema.parse(input);
  const leafHash = parsed.leafHash ?? parsed.receiptLeaf ?? parsed.receiptLeafHash ?? parsed.leaf;
  if (leafHash === undefined) throw new Error("leafHash is required");

  const store = resolveStore(beliefs);
  const records = await store.list("global");
  const rows = records.map((record) => ({ record, stored: readStored(record) }));

  const duplicate = rows.find((row) => row.stored?.statementId === parsed.statementId);
  if (duplicate?.stored !== undefined) {
    const existing = toBelief(duplicate.record, duplicate.stored);
    if (existing === undefined) throw new Error(`stored belief ${parsed.statementId} is unreadable`);
    return existing;
  }

  const validFrom = normalizeInstant(parsed.validFrom ?? parsed.recordedAt ?? new Date(), "validFrom");
  const recordedAt = normalizeInstant(parsed.recordedAt ?? validFrom, "recordedAt");
  const reason = parsed.reason ?? "";

  const prior = rows
    .map((row) => (row.stored === undefined ? undefined : toBelief(row.record, row.stored)))
    .filter((belief): belief is Belief => belief !== undefined && belief.findingId === parsed.findingId)
    .sort(compareBeliefs)
    .filter((belief) => belief.supersededBy === undefined && belief.validTo === undefined)
    .at(-1);

  let incomingEnvelope = createBitemporalEnvelope({
    validFrom,
    recordedAt,
    coverage: "asserted",
  });

  if (prior !== undefined) {
    if (Date.parse(validFrom) <= Date.parse(prior.validFrom)) {
      throw new Error(
        `cannot supersede ${prior.statementId}: validFrom ${validFrom} is not after ${prior.validFrom}. ` +
          "Omega supersession needs a later valid time; a retroactive correction is an operator decision.",
      );
    }
    const heldEnvelope: BitemporalEnvelope =
      readBitemporalEnvelope(priorRecord(rows, prior.id).metadata) ??
      createBitemporalEnvelope({ validFrom: prior.validFrom, recordedAt: prior.recordedAt, coverage: "asserted" });
    const plan = planSupersession(
      { id: prior.statementId, envelope: heldEnvelope, authority: "verified" },
      { id: parsed.statementId, envelope: incomingEnvelope, authority: "verified" },
    );
    const applied = await store.applyTemporalEnvelope(prior.id, plan.heldEnvelope);
    if (applied === undefined) throw new Error(`belief record ${prior.id} disappeared before supersession`);
    incomingEnvelope = plan.incomingEnvelope;
  }

  const stored: JsonObject = {
    statementId: parsed.statementId,
    findingId: parsed.findingId,
    decision: parsed.decision,
    baseSha: parsed.baseSha,
    reason,
    validFrom,
    recordedAt,
    leafHash,
    ...(parsed.justification !== undefined ? { justification: parsed.justification } : {}),
    ...(parsed.product !== undefined ? { product: parsed.product } : {}),
  };

  const saved = await store.put({
    scope: "global",
    kind: "semantic",
    content: `Lucubra belief for ${parsed.findingId}: ${parsed.decision} (${parsed.statementId})`,
    tags: [BELIEF_TAG, findingTag(parsed.findingId), statementTag(parsed.statementId)],
    importance: 1,
    metadata: withBitemporalEnvelope({ [BELIEF_METADATA_KEY]: stored }, incomingEnvelope),
  });

  const belief = toBelief(saved);
  if (belief === undefined) throw new Error("the belief store did not return the record it just wrote");
  return belief;
}

function priorRecord(rows: { record: MemoryRecord; stored: StoredBelief | undefined }[], id: string): MemoryRecord {
  const row = rows.find((candidate) => candidate.record.id === id);
  if (row === undefined) throw new Error(`belief record ${id} disappeared before supersession`);
  return row.record;
}

/**
 * The belief that held at `instant`, or null.
 *
 * Both axes are set to `instant` by default. Omega's temporal gate does the
 * filtering, so a superseded record is visible again for dates before the
 * flip, while the current record is not visible before its validFrom.
 */
export async function beliefAsOf(
  beliefs: BeliefStore,
  findingId: string,
  instant: Instant,
  options: BeliefAsOfOptions = {},
): Promise<Belief | null> {
  const validTime = normalizeInstant(instant, "instant");
  const transactionTime =
    options.transactionTime !== undefined ? normalizeInstant(options.transactionTime, "transactionTime") : validTime;
  const store = resolveStore(beliefs);
  const results = await store.search({
    text: findingId,
    scopes: ["global"],
    kinds: ["semantic"],
    tags: [findingTag(findingId)],
    asOf: { validTime, transactionTime },
    now: validTime,
    limit: 1000,
    retrieval: { strategy: "off", mode: "keyword" },
  });
  const visible = results
    .map((result) => toBelief(result.record))
    .filter((belief): belief is Belief => belief !== undefined && belief.findingId === findingId)
    .sort(compareBeliefs);
  return visible.at(-1) ?? null;
}

/** Every belief for one finding, oldest first. Superseded records stay. */
export async function beliefHistory(beliefs: BeliefStore, findingId: string): Promise<Belief[]> {
  const store = resolveStore(beliefs);
  const records = await store.list("global");
  return records
    .map((record) => toBelief(record))
    .filter((belief): belief is Belief => belief !== undefined && belief.findingId === findingId)
    .sort(compareBeliefs);
}

function assessmentValidFrom(statement: Statement): string | undefined {
  const observed = statement.predicate.oracles
    .map((oracle) => oracle.observedAt)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return observed.at(-1);
}

/**
 * Rebuild the index from the signed log alone.
 *
 * Only assessment statements are beliefs. Fix and withdrawal leaves stay in
 * the log as evidence but are not belief records. A statement does not carry
 * validFrom, so it is derived from the latest oracle observation, matching the
 * assessedAt convention in night.ts. When two statements for one finding
 * derive the same instant, the later log entry is placed one millisecond after
 * the earlier one so Omega's half-open intervals remain a partition.
 */
export async function rebuildFromLog(
  beliefs: BeliefStore,
  log: EvidenceLog,
  trusted: readonly KeyObject[] | KeyObject,
): Promise<void> {
  const keys = Array.isArray(trusted) ? trusted : [trusted];
  const latest = new Map<string, Belief>();

  for (const leaf of log.leaves()) {
    const verified = verifyEnvelope(leaf.envelope, keys);
    if (!verified.ok) continue;
    let parsed: Statement;
    try {
      parsed = Statement.parse(JSON.parse(verified.payload.toString("utf8")));
    } catch {
      continue;
    }
    const predicate = parsed.predicate;
    if (predicate.kind !== "assessment") continue;
    const decision = VexStatus.safeParse(predicate.decision);
    if (!decision.success) continue;

    const findingId = predicate.finding.id;
    if (!latest.has(findingId)) {
      const history = await beliefHistory(beliefs, findingId);
      const last = history.at(-1);
      if (last !== undefined) latest.set(findingId, last);
    }
    const prior = latest.get(findingId);

    let validFrom = assessmentValidFrom(parsed) ?? prior?.validFrom ?? EPOCH;
    if (prior !== undefined && Date.parse(validFrom) <= Date.parse(prior.validFrom)) {
      validFrom = laterInstant(prior.validFrom);
    }

    const digest = parsed.subject[0]?.digest;
    const baseSha = digest !== undefined && "gitCommit" in digest ? digest.gitCommit : (predicate.statementId.split(":").at(-1) ?? "");

    const belief = await recordBelief(beliefs, {
      statementId: predicate.statementId,
      findingId,
      decision: decision.data,
      ...(predicate.justification !== undefined ? { justification: predicate.justification } : {}),
      baseSha,
      reason: predicate.reason ?? predicate.impactStatement ?? "",
      validFrom,
      recordedAt: validFrom,
      leafHash: toHex(leaf.leafHash),
    });
    latest.set(findingId, belief);
  }
}