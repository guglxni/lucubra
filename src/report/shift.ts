/**
 * Shift facts from the append-only run log (runs/<date>.jsonl). The log is the
 * only source of timing and step facts, so a report rebuilt after the night
 * sees the final numbers, and a report written mid-cycle can say "so far".
 *
 * The parser is deliberately forgiving: a process can die between writing half
 * a line and the newline, so an unparseable line is skipped.
 */

export interface ShiftCycle {
  cycle: number;
  status: "done" | "replayed" | "failed" | "in_progress";
  startedAt: string | null;
  endedAt: string | null;
}

export interface ShiftRestart {
  at: string;
  secondsSincePrevious: number;
}

export interface ShiftFailedStep {
  step: string;
  count: number;
  firstError: string;
}

export interface ShiftStep {
  task: string;
  step: string;
  status: string;
  replayed: boolean;
}

export interface ShiftChange {
  id: string;
  from: string;
  to: string;
  cycle: number;
  ts: string;
  baseSha: string;
  /** True when the cycle before this one looked at another commit. */
  codeMoved: boolean;
}

export interface ShiftFacts {
  /** First process start, normally the first night.resume timestamp. */
  firstStart: string | null;
  lastEvent: string | null;
  durationMs: number;
  hours: number;
  cyclesStarted: number;
  cyclesSucceeded: number;
  cyclesFailed: number;
  /** Successful cycles that replayed the journal without new work. */
  cyclesReplayed: number;
  cycles: ShiftCycle[];
  /** Every night.resume after the first one. */
  restarts: ShiftRestart[];
  failedSteps: ShiftFailedStep[];
  pullFailures: number;
  fixFailures: number;
  pullErrors: string[];
  fixErrors: string[];
  steps: ShiftStep[];
  /** Answers that changed after an advisory had already been seen. */
  changes: ShiftChange[];
  /** The last event is not night.end, so the shift is still running. */
  inProgress: boolean;
  eventCount: number;
}

type RawEvent = Record<string, unknown>;

const DECISIONS = new Set(["not_affected", "affected", "under_investigation", "fixed"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function firstLine(value: unknown): string {
  let raw: string;
  if (typeof value === "string") raw = value;
  else if (value === null || value === undefined) raw = "";
  else {
    try {
      raw = JSON.stringify(value) ?? "";
    } catch {
      raw = String(value);
    }
  }
  const lines = raw.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return commandReason(lines) ?? lines[0] ?? "failed with no error recorded";
}

/** Node puts the whole command on the first line; what the tool itself said comes after it. */
function commandReason(lines: string[]): string | null {
  const prefix = "Command failed: ";
  const command = lines[0];
  if (!command?.startsWith(prefix)) return null;
  const said = lines.slice(1);
  const reason = said.find((l) => l.startsWith("error: ")) ?? said.find((l) => l.startsWith("fatal: ")) ?? said[0];
  if (reason === undefined) return null;
  const program = command.slice(prefix.length).split(" ")[0]?.split("/").at(-1) ?? "";
  return `${program}: ${reason.replace(/^(?:error|fatal): /, "")}`;
}

/**
 * Error text for a report: absolute paths under a home folder or a mounted
 * volume become "[path]", and the result is at most `max` characters.
 */
const HOME_OR_VOLUME_PATH = /(?<![A-Za-z0-9_/-])(?:\/Users\/[^/\s]+(?:\/[^\s]*)?|\/home\/[^/\s]+(?:\/[^\s]*)?|\/root(?:\/[^\s]*)?|\/Volumes(?:\/[^\s]+)+|[A-Za-z]:\\Users\\[^\\\s]+(?:\\[^\s]*)?|[A-Za-z]:\\[^\s]+)/g;

export function cleanErrorText(text: string, max = 160): string {
  const first = (text.split("\n")[0] ?? "").trim();
  const scrubbed = scrubPaths(first).replace(/\s+/g, " ").trim();
  if (scrubbed.length <= max) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, max - 3)).trimEnd()}...`;
}

/** Replace absolute paths under a home folder or a mounted volume with "[path]". */
export function scrubPaths(text: string): string {
  return text.replace(HOME_OR_VOLUME_PATH, "[path]");
}

function eventTs(event: RawEvent): string | null {
  return typeof event["ts"] === "string" ? (event["ts"] as string) : null;
}

function parseTime(ts: string | null): number | null {
  if (!ts) return null;
  const value = Date.parse(ts);
  return Number.isFinite(value) ? value : null;
}

function cycleBase(event: RawEvent): string | null {
  const value = event["baseSha"];
  return typeof value === "string" && value !== "" ? value : null;
}

function noteDecisions(raw: unknown, where: Omit<ShiftChange, "id" | "from" | "to">, lastDecision: Map<string, string>, changes: ShiftChange[]): void {
  const decisions = asRecord(raw);
  if (!decisions) return;
  for (const [id, decision] of Object.entries(decisions)) {
    if (id.trim() === "" || typeof decision !== "string" || !DECISIONS.has(decision)) continue;
    const previous = lastDecision.get(id);
    if (previous !== undefined && previous !== decision) {
      changes.push({ id, from: previous, to: decision, ...where });
    }
    lastDecision.set(id, decision);
  }
}

export function readShift(jsonl: string): ShiftFacts {
  const events: RawEvent[] = [];
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim().replace(/^\uFEFF/, "");
    if (trimmed === "") continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const record = asRecord(parsed);
      if (record && typeof record["event"] === "string" && typeof record["ts"] === "string") events.push(record);
    } catch {
      // A half-written last line is normal after a kill. Ignore it.
    }
  }

  const firstStart = events.length > 0 ? eventTs(events[0]!) : null;
  let lastEvent: string | null = null;
  for (let i = events.length - 1; i >= 0; i--) {
    const ts = eventTs(events[i]!);
    if (ts) {
      lastEvent = ts;
      break;
    }
  }
  const firstMs = parseTime(firstStart);
  const lastMs = parseTime(lastEvent);
  const durationMs = firstMs !== null && lastMs !== null ? Math.max(0, lastMs - firstMs) : 0;

  // A cycle number names a slot in the schedule, not one run of it. A durable
  // replay writes the same number again, so keep one entry per cycle.start.
  const cycles: ShiftCycle[] = [];
  const openCyclesByNumber = new Map<number, ShiftCycle[]>();
  const failedByStep = new Map<string, { count: number; firstError: string }>();
  const steps: ShiftStep[] = [];
  const pullErrors: string[] = [];
  const fixErrors: string[] = [];
  const lastDecision = new Map<string, string>();
  const changes: ShiftChange[] = [];
  let previousCycleBase: string | null = null;
  let cyclesStarted = 0;
  let cyclesSucceeded = 0;
  let cyclesFailed = 0;
  let cyclesReplayed = 0;
  let pullFailures = 0;
  let fixFailures = 0;

  for (const event of events) {
    const ts = eventTs(event);
    const kind = event["event"];

    if (kind === "cycle.start") {
      cyclesStarted++;
      const cycle = typeof event["cycle"] === "number" ? (event["cycle"] as number) : cyclesStarted - 1;
      const record: ShiftCycle = { cycle, status: "in_progress", startedAt: ts, endedAt: null };
      cycles.push(record);
      const open = openCyclesByNumber.get(cycle);
      if (open) open.push(record);
      else openCyclesByNumber.set(cycle, [record]);
      continue;
    }

    if (kind === "cycle.end") {
      const cycle = typeof event["cycle"] === "number" ? (event["cycle"] as number) : 0;
      const baseSha = cycleBase(event);
      const codeMoved = baseSha !== null && previousCycleBase !== null && baseSha !== previousCycleBase;
      noteDecisions(event["decisions"], { cycle, ts: ts ?? "", baseSha: baseSha ?? "", codeMoved }, lastDecision, changes);
      previousCycleBase = baseSha;
      const succeeded = event["assess"] === "succeeded";
      const replayed = event["replayed"] === true;
      if (succeeded) {
        cyclesSucceeded++;
        if (replayed) cyclesReplayed++;
      } else {
        cyclesFailed++;
      }
      const status: ShiftCycle["status"] = succeeded ? (replayed ? "replayed" : "done") : "failed";
      const open = openCyclesByNumber.get(cycle);
      const existing = open?.pop();
      if (existing) {
        existing.status = status;
        existing.endedAt = ts;
      }
      if (open?.length === 0) openCyclesByNumber.delete(cycle);
      continue;
    }

    if (kind === "cycle.error") {
      cyclesFailed++;
      const cycle = typeof event["cycle"] === "number" ? (event["cycle"] as number) : 0;
      const open = openCyclesByNumber.get(cycle);
      const existing = open?.pop();
      if (existing) {
        existing.status = "failed";
        existing.endedAt = ts;
      }
      if (open?.length === 0) openCyclesByNumber.delete(cycle);
      continue;
    }

    if (kind === "epoch") {
      const task = typeof event["task"] === "string" ? (event["task"] as string) : "";
      const rawSteps = Array.isArray(event["steps"]) ? (event["steps"] as unknown[]) : [];
      for (const raw of rawSteps) {
        const step = asRecord(raw);
        if (!step) continue;
        const stepId = typeof step["step"] === "string" ? (step["step"] as string) : "";
        if (stepId === "") continue;
        const status = typeof step["status"] === "string" ? (step["status"] as string) : "unknown";
        const replayed = step["replayed"] === true;
        steps.push({ task, step: stepId, status, replayed });
        if (status === "failed") {
          const prior = failedByStep.get(stepId);
          if (prior) prior.count++;
          else failedByStep.set(stepId, { count: 1, firstError: firstLine(step["error"]) });
        }
      }
      continue;
    }

    if (kind === "pull.failed") {
      pullFailures++;
      pullErrors.push(firstLine(event["error"]));
      continue;
    }

    if (kind === "fix.failed") {
      fixFailures++;
      fixErrors.push(firstLine(event["error"]));
    }
  }

  const restarts: ShiftRestart[] = [];
  let resumeCount = 0;
  let previousMs: number | null = null;
  for (const event of events) {
    const ts = eventTs(event);
    const ms = parseTime(ts);
    if (event["event"] === "night.resume") {
      resumeCount++;
      if (resumeCount > 1) {
        restarts.push({
          at: ts ?? "",
          secondsSincePrevious: ms === null || previousMs === null ? 0 : Math.max(0, Math.round((ms - previousMs) / 1000)),
        });
      }
    }
    if (ms !== null) previousMs = ms;
  }

  cycles.sort((a, b) => a.cycle - b.cycle);
  const failedSteps = [...failedByStep.entries()].map(([step, value]) => ({ step, count: value.count, firstError: value.firstError }));

  return {
    firstStart,
    lastEvent,
    durationMs,
    hours: durationMs / 3600_000,
    cyclesStarted,
    cyclesSucceeded,
    cyclesFailed,
    cyclesReplayed,
    cycles,
    restarts,
    failedSteps,
    pullFailures,
    fixFailures,
    pullErrors,
    fixErrors,
    steps,
    changes,
    inProgress: events.length > 0 && events[events.length - 1]!["event"] !== "night.end",
    eventCount: events.length,
  };
}