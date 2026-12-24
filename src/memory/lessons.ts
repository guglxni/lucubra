/**
 * Lessons that carry from one night to the next, on Omega operational memory.
 *
 * Lessons are advice for prompts. They are never evidence and never reach
 * src/vex. Lucubra builds each sentence from a fixed template and checked
 * values; model text and raw tool output are never copied into a lesson.
 *
 * The store is Omega's operational-lesson scope: agent-scoped, demoted below
 * taught knowledge, deduplicated on refresh and expired after 14 days.
 */
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  FileMemoryStore,
  OMEGA_OPERATIONAL_LESSON_PROTOCOL,
  OPERATIONAL_LESSON_TAG,
  recordOperationalLesson,
  type JsonObject,
  type MemoryRecord,
  type MemoryStore,
  type OperationalLessonResult,
} from "@future-agi/omega-memory";
import {
  DreamingEngine,
  FileDreamReceiptStore,
  type DreamRollbackResult,
} from "@future-agi/omega-memory/dreaming";

export const LESSON_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const LESSONS_RELATIVE = join(".omega", "lessons.json");
const DREAMS_RELATIVE = join(".omega", "dreams");
const RECEIPTS_NAME = "receipts.json";
const MEMORY_DOCUMENT_KEYS = ["version", "records", "blocks", "links", "operations"];
const MEMORY_LISTS = ["records", "blocks", "links", "operations"];

export type LessonClock = Date | number | string | (() => Date | number | string);
export type LessonRole = "fixer" | "challenger";

/** One sentence Lucubra wrote, with the facts that route it to a prompt. */
export interface Lesson {
  text: string;
  role: LessonRole;
  package?: string;
  advisory?: string;
}

export type LessonInput = Lesson | string;
/** The lesson store itself, or the result of openLessons. */
export type LessonStore = MemoryStore | { store: MemoryStore };

export interface OpenLessonsResult {
  store: FileMemoryStore;
  /** Alias, so the open result can be passed straight back to the helpers. */
  memory: FileMemoryStore;
  path: string;
  note: string | null;
}

export type PackageFact = string | { name?: string; version?: string };

export interface FixLessonFact {
  findingId: string;
  package: PackageFact;
  targetVersion: string;
  author?: string;
  passed: boolean;
  stoppedAt?: string | null;
  detail?: string;
}

export interface DebateLessonFact {
  findingId: string;
  package: PackageFact;
  outcome: string;
}

export interface NightLessonFacts {
  fixes?: readonly FixLessonFact[];
  debates?: readonly DebateLessonFact[];
  /** Accepted aliases for callers that name the two fact lists in full. */
  fixResults?: readonly FixLessonFact[];
  debateOutcomes?: readonly DebateLessonFact[];
}

export interface LessonsForOptions {
  role: LessonRole;
  package?: string;
}

export interface DreamSummary {
  dreamId: string;
  before: number;
  after: number;
  expired: number;
  merged: number;
}

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const LESSON_AT = "lessonAt";
const LESSON_ROLE = "lessonRole";
const LESSON_PACKAGE = "lessonPackage";
const LESSON_ADVISORY = "lessonAdvisory";

function clockNow(now: LessonClock | undefined): Date {
  const value = typeof now === "function" ? now() : now;
  if (value === undefined) return new Date();
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error("now must be a valid clock");
    return new Date(value.getTime());
  }
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value);
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  throw new Error("now must be a Date, epoch milliseconds, an ISO string, or a function returning one");
}

function resolveStore(memory: LessonStore): MemoryStore {
  if (typeof memory === "object" && memory !== null && "store" in memory) {
    const candidate = (memory as { store?: unknown }).store;
    if (candidate !== undefined && candidate !== null && typeof candidate === "object") {
      return candidate as MemoryStore;
    }
  }
  return memory as MemoryStore;
}

function checkedPackage(value: PackageFact | undefined): string | undefined {
  const raw = typeof value === "string" ? value : value?.name;
  if (typeof raw !== "string") return undefined;
  const name = raw.trim();
  return name.length > 0 && name.length <= 214 && NPM_NAME.test(name) ? name : undefined;
}

function checkedVersion(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const version = value.trim();
  return version.length > 0 && version.length <= 64 && SEMVER.test(version) ? version : undefined;
}

function checkedAdvisory(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim();
  return id.length > 0 && id.length <= 128 && ADVISORY_ID.test(id) ? id : undefined;
}

function isExpired(metadata: MemoryRecord["metadata"], nowMs: number): boolean {
  const expiresAt = metadata?.["expiresAt"];
  if (typeof expiresAt !== "string") return false;
  return Date.parse(expiresAt) <= nowMs;
}

/** Match the fixed rule names in src/verify/diff.ts. Never return the raw detail. */
function diffPolicyRule(detail: string): string {
  const rules: [RegExp, string][] = [
    [/eval, Function, Reflect or __proto__ added/, "eval, Function, Reflect or __proto__ added"],
    [/skipped or focused test added/, "skipped or focused test added"],
    [/test file deleted/, "test file deleted"],
    [/test\(s\) removed/, "tests were removed"],
    [/under a fail-closed path/, "a fail-closed path was changed"],
    [/changed lines, cap is/, "the changed-line cap was exceeded"],
  ];
  for (const [pattern, rule] of rules) if (pattern.test(detail)) return rule;
  return "the diff policy refused the change";
}

function refusedFixSentence(pkg: string, version: string, rung: "suite" | "coverage" | "repro"): string {
  if (rung === "suite") {
    return `The ${pkg}@${version} upgrade was refused at suite: the target app's own tests failed.`;
  }
  if (rung === "coverage") {
    return `The ${pkg}@${version} upgrade was refused at coverage: the changed lines are not covered.`;
  }
  return `The ${pkg}@${version} upgrade was refused at repro: the advisory is still present or a new advisory appeared.`;
}

/**
 * Turn one night's facts into lessons. Pure: no clock, no store, no model.
 * A passing fix gives no lesson unless its own detail says the new test proves
 * nothing. Free text is only ever matched against known shapes; the sentence
 * itself is Lucubra's.
 */
export function lessonsFromNight(input: NightLessonFacts): Lesson[] {
  const lessons: Lesson[] = [];
  const fixes = [...(input.fixes ?? []), ...(input.fixResults ?? [])];
  for (const fix of fixes) {
    const pkg = checkedPackage(fix.package);
    if (pkg === undefined) continue;
    const version = checkedVersion(fix.targetVersion);
    const advisory = checkedAdvisory(fix.findingId);
    const base = { role: "fixer" as const, package: pkg, ...(advisory !== undefined ? { advisory } : {}) };
    const detail = typeof fix.detail === "string" ? fix.detail : "";
    const provesNothing = /also passes on the old version|does not prove the fix/i.test(detail);

    if (fix.passed) {
      if (provesNothing && version !== undefined) {
        lessons.push({
          ...base,
          text: `A new regression test for ${pkg}@${version} also passes on the old vulnerable version, so it proves nothing.`,
        });
      }
      continue;
    }
    if (version === undefined) continue;
    if (fix.stoppedAt === "diff_policy") {
      lessons.push({
        ...base,
        text: `The ${pkg}@${version} change was refused by the diff policy (diff_policy): ${diffPolicyRule(detail)}. Do not repeat that change.`,
      });
      continue;
    }
    if (fix.stoppedAt === "suite" || fix.stoppedAt === "coverage" || fix.stoppedAt === "repro") {
      lessons.push({ ...base, text: refusedFixSentence(pkg, version, fix.stoppedAt) });
    }
  }

  const debates = [...(input.debates ?? []), ...(input.debateOutcomes ?? [])];
  for (const debate of debates) {
    const pkg = checkedPackage(debate.package);
    if (pkg === undefined) continue;
    const advisory = checkedAdvisory(debate.findingId);
    const base = { role: "challenger" as const, package: pkg, ...(advisory !== undefined ? { advisory } : {}) };
    const outcome = typeof debate.outcome === "string" ? debate.outcome.trim().toLowerCase() : "";
    if (outcome === "contested") {
      lessons.push({
        ...base,
        text: `The claim about ${advisory ?? pkg}${advisory === undefined ? "" : ` in ${pkg}`} stayed contested. Treat it as unresolved until new evidence arrives.`,
      });
    } else if (outcome === "refuted" && advisory !== undefined) {
      lessons.push({
        ...base,
        text: `The other checks cleared ${advisory} in ${pkg}, but the debate found a path to it. Look for calls those checks cannot see, such as code built from a caller's input.`,
      });
    }
  }
  return lessons;
}

function isRecordLike(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const record = value as { id?: unknown; scope?: unknown; content?: unknown };
  return typeof record.id === "string" && typeof record.scope === "string" && typeof record.content === "string";
}

/** The same top-level format check FileMemoryStore applies, without reading it. */
function memoryDocumentProblem(raw: unknown): string | null {
  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    return raw.some(isRecordLike) ? null : "not a memory document";
  }
  if (raw === null || typeof raw !== "object") return "not a memory document";
  const doc = raw as Record<string, unknown>;
  if (doc["omegaMemoryEncrypted"] === 1) {
    const sealed = ["alg", "iv", "tag", "data", "keyId"].every((key) => typeof doc[key] === "string");
    return sealed ? null : "a damaged sealed memory document";
  }
  const keys = Object.keys(doc);
  if (keys.length > 0 && !MEMORY_DOCUMENT_KEYS.some((key) => key in doc)) return "not a memory document";
  for (const list of MEMORY_LISTS) {
    if (Object.hasOwn(doc, list) && !Array.isArray(doc[list])) return `a non-array ${list} collection`;
  }
  return null;
}

function damagedBackupName(file: string, now: Date): string {
  const plain = `${file}.damaged`;
  if (!existsSync(plain)) return plain;
  return `${plain}-${now.toISOString().replace(/[:.]/g, "-")}`;
}

/**
 * Open the lesson store. A damaged document must not stop a night: it is moved
 * aside under a .damaged name, the note says so, and a fresh empty store is
 * returned. The `now` is used by callers that inject a clock; the store itself
 * reads no clock option.
 */
export function openLessons(root: string, now?: LessonClock): OpenLessonsResult {
  const dir = join(resolve(root), ".omega");
  const file = join(dir, "lessons.json");
  mkdirSync(dir, { recursive: true });
  let note: string | null = null;

  if (existsSync(file)) {
    let problem: string | null;
    try {
      problem = memoryDocumentProblem(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      problem = "unreadable JSON";
    }
    if (problem !== null) {
      const backup = damagedBackupName(file, clockNow(now));
      try {
        renameSync(file, backup);
        note = `lessons file was damaged (${problem}); moved it to ${backup} and started empty`;
      } catch (e) {
        note = `lessons file was damaged (${problem}); could not move it aside: ${
          e instanceof Error ? e.message : String(e)
        }`;
      }
    }
  }

  const options = { embedder: null, readLog: false, now };
  const store = new FileMemoryStore(file, options);
  return { store, memory: store, path: file, note };
}

/**
 * Record lessons as operational memory. The same sentence again refreshes the
 * one record and extends its 14-day expiry. Only checked tags and metadata are
 * written; the sentence itself already came from a template.
 */
export async function recordLessons(
  memory: LessonStore,
  lessons: readonly LessonInput[],
  now: LessonClock,
): Promise<OperationalLessonResult[]> {
  const store = resolveStore(memory);
  const at = clockNow(now);
  const results: OperationalLessonResult[] = [];
  for (const entry of lessons) {
    const lesson: Lesson = typeof entry === "string" ? { text: entry, role: "fixer" } : entry;
    const role: LessonRole = lesson.role === "challenger" ? "challenger" : "fixer";
    const pkg = checkedPackage(lesson.package);
    const advisory = checkedAdvisory(lesson.advisory);
    const tags = new Set<string>([role]);
    if (pkg !== undefined) tags.add(pkg);
    if (advisory !== undefined) tags.add(advisory);
    const metadata: JsonObject = {
      [LESSON_ROLE]: role,
      [LESSON_AT]: at.toISOString(),
      ...(pkg !== undefined ? { [LESSON_PACKAGE]: pkg } : {}),
      ...(advisory !== undefined ? { [LESSON_ADVISORY]: advisory } : {}),
    };
    results.push(
      await recordOperationalLesson(store, {
        content: lesson.text,
        tags: [...tags],
        importance: 0.6,
        agentId: "lucubra",
        metadata,
        now: () => at.getTime(),
        ttlMs: LESSON_TTL_MS,
      }),
    );
  }
  return results;
}

function lessonTime(record: MemoryRecord): number {
  const own = record.metadata?.[LESSON_AT];
  if (typeof own === "string") {
    const parsed = Date.parse(own);
    if (Number.isFinite(parsed)) return parsed;
  }
  const created = Date.parse(record.createdAt);
  return Number.isFinite(created) ? created : 0;
}

function rawPackageTag(record: MemoryRecord): string | undefined {
  for (const tag of record.tags) {
    if (tag === OPERATIONAL_LESSON_TAG || tag === "fixer" || tag === "challenger") continue;
    if (tag.startsWith("role:") || tag.startsWith("advisory:") || tag.startsWith("package:")) continue;
    if (/^(?:GHSA|CVE|OSV|PYSEC|RUSTSEC|GO|MAL)-/i.test(tag)) continue;
    if (NPM_NAME.test(tag)) return tag;
  }
  return undefined;
}

function lessonPackageOf(record: MemoryRecord): string | undefined {
  const value = record.metadata?.[LESSON_PACKAGE];
  if (typeof value === "string") return value;
  // Records written by recordLessons always carry our metadata, so a missing
  // package there means a general lesson. Only infer from tags for foreign ones.
  if (record.metadata?.[LESSON_AT] !== undefined || record.metadata?.[LESSON_ROLE] !== undefined) {
    return undefined;
  }
  const prefixed = record.tags.find((tag) => tag.startsWith("package:"));
  if (prefixed !== undefined) return prefixed.slice("package:".length);
  return rawPackageTag(record);
}

function isLessonRecord(record: MemoryRecord): boolean {
  return (
    record.metadata?.["operationalLessonProtocol"] === OMEGA_OPERATIONAL_LESSON_PROTOCOL ||
    record.tags.includes(OPERATIONAL_LESSON_TAG)
  );
}

function roleMatches(record: MemoryRecord, role: LessonRole): boolean {
  return (
    record.metadata?.[LESSON_ROLE] === role ||
    record.tags.includes(role) ||
    record.tags.includes(`role:${role}`)
  );
}

/**
 * Live lessons for one role: package-specific first, then general, newest
 * first, at most five. Expired records are filtered with Omega's own expiry
 * rule (expiresAt <= now).
 */
export async function lessonsFor(
  memory: LessonStore,
  options: LessonsForOptions,
  now: LessonClock,
): Promise<string[]> {
  const store = resolveStore(memory);
  const nowMs = clockNow(now).getTime();
  const wanted = options.package !== undefined ? checkedPackage(options.package) : undefined;
  const records = await store.list("agent");
  const visible = records.filter(
    (record) =>
      record.agentId === "lucubra" &&
      isLessonRecord(record) &&
      roleMatches(record, options.role) &&
      !isExpired(record.metadata, nowMs),
  );
  visible.sort((a, b) => lessonTime(b) - lessonTime(a));

  const specific: MemoryRecord[] = [];
  const general: MemoryRecord[] = [];
  for (const record of visible) {
    const pkg = lessonPackageOf(record);
    if (pkg === undefined) general.push(record);
    else if (wanted !== undefined && pkg === wanted) specific.push(record);
  }
  const ordered = wanted !== undefined ? [...specific, ...general] : general;
  return ordered.slice(0, 5).map((record) => record.content);
}

function dreamPaths(root: string): {
  stateDir: string;
  receiptStore: FileDreamReceiptStore;
  storeFilePath: string;
} {
  const stateDir = join(resolve(root), DREAMS_RELATIVE);
  return {
    stateDir,
    receiptStore: new FileDreamReceiptStore(join(stateDir, RECEIPTS_NAME)),
    storeFilePath: join(resolve(root), LESSONS_RELATIVE),
  };
}

/**
 * One no-model dream cycle. Expired lessons are purged by Omega. If the engine
 * writes a sentence Lucubra did not write, or removes a lesson that was still
 * live at `now`, the cycle is rolled back and the caller is told.
 */
export async function dream(root: string, memory: LessonStore, now: LessonClock): Promise<DreamSummary> {
  const store = resolveStore(memory);
  const at = clockNow(now);
  const nowIso = at.toISOString();
  const nowMs = at.getTime();
  const { stateDir, receiptStore, storeFilePath } = dreamPaths(root);
  const engine = new DreamingEngine({ store, receiptStore, storeFilePath, stateDir });

  const beforeRecords = await store.list("agent");
  const liveBefore = beforeRecords.filter((record) => !isExpired(record.metadata, nowMs));
  const beforeContents = new Set(beforeRecords.map((record) => record.content));

  const receipt = await engine.runDreamCycle({
    now: () => nowIso,
    storeFilePath,
    stateDir,
    trigger: "manual",
  });

  const afterRecords = await store.list("agent");
  const afterIds = new Set(afterRecords.map((record) => record.id));
  const dropped = liveBefore.filter((record) => !afterIds.has(record.id));
  const newTexts = [
    ...receipt.lessons.map((lesson) => lesson.content),
    ...receipt.abstractions.map((abstraction) => abstraction.content),
  ].filter((content) => !beforeContents.has(content));

  if (dropped.length > 0 || newTexts.length > 0) {
    const rollback = await engine.rollbackDreamCycle(receipt.dreamId, { now: () => nowIso });
    const reason = dropped.length > 0
      ? `dropped ${dropped.length} live lesson(s)`
      : "merged lessons into text Lucubra did not write";
    throw new Error(
      `dream ${receipt.dreamId} was rolled back: ${reason}; restored=${rollback.restored} byteExact=${rollback.byteExact}`,
    );
  }

  return {
    dreamId: receipt.dreamId,
    before: receipt.metrics.beforeRecordCount,
    after: receipt.metrics.afterRecordCount,
    expired: receipt.metrics.expiredPurged,
    merged: receipt.metrics.lessonsSynthesized,
  };
}

/** Undo one dream cycle through Omega's snapshot-backed rollback. */
export async function undoDream(
  root: string,
  memory: LessonStore,
  dreamId: string,
  now?: LessonClock,
): Promise<DreamRollbackResult> {
  const store = resolveStore(memory);
  const { stateDir, receiptStore, storeFilePath } = dreamPaths(root);
  const engine = new DreamingEngine({ store, receiptStore, storeFilePath, stateDir });
  return engine.rollbackDreamCycle(dreamId, { now: () => clockNow(now).toISOString() });
}