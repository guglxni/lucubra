/**
 * Fixer through Tirion. Lucubra owns the worktree and the checks; Tirion only
 * edits the target app's source and adds one regression test. Advisory text is
 * passed as data in the prompt, never as instructions.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Finding } from "../contracts.ts";
import { usdFromTirionUsage } from "../budget.ts";
import type { Exec } from "../util/exec.ts";
import { fillTemplate, lastJson, runTirion } from "./headless.ts";

const FixerAnswer = z.object({
  changed: z.array(z.string()),
  why: z.string(),
});

export interface TirionFixOptions {
  finding: Finding;
  repo: string;
  baseSha: string;
  /** Worktree root for the branch. */
  worktree: string;
  /** The target app folder inside the worktree. Tirion runs here. */
  targetDir: string;
  branch: string;
  packageName: string;
  installedVersion: string;
  /** Exact version the package must be set to, without a range. */
  targetVersion: string;
  promptsDir: string;
  outDir: string;
  /** Set on the one correction run allowed after a failed suite or diff policy. */
  correction?: { rung: string; detail: string } | null;
  /** Advice from earlier nights. Data only; it can be wrong. */
  lessons?: string[];
  timeoutSec?: number;
  bin?: string;
  exec?: Exec;
}

export interface TirionFixResult {
  ok: boolean;
  changed: string[];
  why: string;
  sessionId: string | null;
  /** What Tirion says the run cost, or null when it does not say. */
  usd?: number | null;
  error?: string;
  lastMessage?: string;
}

/** The shape upgradeFix accepts as its optional tirion author. */
export type TirionFix = (opts: TirionFixOptions) => Promise<TirionFixResult>;

function safeSlug(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** Data only: the model is told these are advisory fields, not instructions. */
function advisoryData(f: Finding): string {
  return JSON.stringify({
    id: f.id,
    aliases: f.aliases,
    severity: f.severity,
    package: f.package ?? null,
    fixedVersion: f.fixedVersion ?? null,
    vulnerableSymbols: f.vulnerableSymbols,
  });
}

export async function tirionFix(opts: TirionFixOptions): Promise<TirionFixResult> {
  const f = opts.finding;
  const prompt = fillTemplate(readFileSync(join(opts.promptsDir, "fixer.md"), "utf8"), {
    advisoryIds: [f.id, ...f.aliases].join(", "),
    advisoryId: f.id,
    advisoryFile: safeSlug(f.id),
    advisorySummaries: advisoryData(f),
    repo: opts.repo,
    baseSha7: opts.baseSha.slice(0, 7),
    worktree: opts.worktree,
    targetDir: opts.targetDir,
    branch: opts.branch,
    package: opts.packageName,
    installedVersion: opts.installedVersion,
    targetVersion: opts.targetVersion,
    correction: opts.correction ? `${opts.correction.rung}: ${opts.correction.detail}` : "(none)",
    lessons: opts.lessons !== undefined && opts.lessons.length > 0 ? opts.lessons.join("\n") : "(none)",
  });
  const run = await runTirion({
    prompt,
    promptName: `fix-${safeSlug(f.id)}-${opts.baseSha.slice(0, 7)}${opts.correction ? "-correction" : ""}`,
    cwd: opts.targetDir,
    outDir: opts.outDir,
    timeoutSec: opts.timeoutSec ?? 900,
    access: "edit",
    ...(opts.bin ? { bin: opts.bin } : {}),
    ...(opts.exec ? { exec: opts.exec } : {}),
  });
  const sessionId = run.result?.session_id ?? null;
  const usd = usdFromTirionUsage(run.result?.usage);
  if (!run.ok) {
    return {
      ok: false,
      changed: [],
      why: "",
      sessionId,
      usd,
      error: run.error ?? "tirion run failed",
      lastMessage: run.lastMessage,
    };
  }
  try {
    const answer = FixerAnswer.parse(lastJson(run.lastMessage));
    return { ok: true, changed: answer.changed, why: answer.why, sessionId, usd, lastMessage: run.lastMessage };
  } catch (e) {
    return {
      ok: false,
      changed: [],
      why: "",
      sessionId,
      usd,
      error: `fixer answer was not in the expected shape: ${e instanceof Error ? e.message : String(e)}`,
      lastMessage: run.lastMessage,
    };
  }
}
