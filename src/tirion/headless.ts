/**
 * Tirion headless runner. Shape checked on 22 Dec 2026 against Tirion 0.5.0:
 * `tirion -p @file --format result-json` prints one JSON object with
 * schema_version, outcome.status, exit_code, exit_classification, tools,
 * usage and error. The agent's last message is captured with
 * --output-last-message. Exit codes per docs/SETUP.md section 7.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { defaultExec, type Exec } from "../util/exec.ts";

export const TirionResult = z
  .object({
    schema_version: z.number().int(),
    outcome: z.object({ status: z.string() }).passthrough(),
    exit_code: z.number().int(),
    exit_classification: z.string().optional(),
    session_id: z.string().optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type TirionResult = z.infer<typeof TirionResult>;

export interface TirionRun {
  ok: boolean;
  exitCode: number | null;
  result: TirionResult | null;
  lastMessage: string;
  error?: string;
  /** 75 means the provider connection dropped and the same session can be resumed. */
  resumable: boolean;
}

/** Fill {{placeholders}} from already-parsed values only. Unknown placeholders stay visible. */
export function fillTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (k in values ? values[k]! : m));
}

/** Tools the fixer never gets. Names from `tirion permissions tools`, checked against 0.6.0. */
export const EDIT_DENIED_TOOLS = ["shell", "webfetch", "websearch", "vortex_*", "browser_*", "mcp__*"] as const;

export type TirionAccess = "read" | "edit";

export async function runTirion(opts: {
  prompt: string;
  promptName: string;
  cwd: string;
  outDir: string;
  timeoutSec?: number;
  /**
   * "read": ask mode with the shell tool denied, for reviewers.
   * "edit": file edits inside the workspace only, for the fixer. No shell, web, browser or MCP tools;
   * anything else that would need approval still ends the run (fail-on-ask).
   * Omitted: no extra flags.
   */
  access?: TirionAccess;
  bin?: string;
  exec?: Exec;
}): Promise<TirionRun> {
  mkdirSync(opts.outDir, { recursive: true });
  const promptFile = join(opts.outDir, `${opts.promptName}.md`);
  const lastFile = join(opts.outDir, `${opts.promptName}.last.txt`);
  writeFileSync(promptFile, opts.prompt);
  const exec = opts.exec ?? defaultExec;
  const timeout = opts.timeoutSec ?? 900;
  const accessArgs = opts.access === "read"
    ? ["--mode", "ask", "--deny-tool", "shell"]
    : opts.access === "edit"
      ? ["--access", "workspace", ...EDIT_DENIED_TOOLS.flatMap((t) => ["--deny-tool", t])]
      : [];
  const r = await exec(opts.bin ?? "tirion", [
    "-p", `@${promptFile}`,
    "--cd", opts.cwd,
    "--format", "result-json",
    "--prompt-permission-mode", "fail-on-ask",
    ...accessArgs,
    "--timeout", String(timeout),
    "--output-last-message", lastFile,
  ], { cwd: opts.cwd, timeoutMs: (timeout + 60) * 1000 });
  if (r.spawnError) return { ok: false, exitCode: null, result: null, lastMessage: "", error: `tirion did not start: ${r.spawnError}`, resumable: false };
  let result: TirionResult | null = null;
  try { result = TirionResult.parse(JSON.parse(r.stdout.trim().split("\n").pop() ?? "")); } catch { /* reported below */ }
  const lastMessage = existsSync(lastFile) ? readFileSync(lastFile, "utf8") : "";
  const ok = r.code === 0 && result?.outcome.status !== "failed";
  return {
    ok,
    exitCode: r.code,
    result,
    lastMessage,
    ...(ok ? {} : { error: result?.error ?? (r.stderr.trim().split("\n").slice(-3).join(" ") || `tirion exited ${r.code}`) }),
    resumable: r.code === 75,
  };
}

/**
 * Is Tirion installed and signed in? Reads `tirion doctor --json`: ready when
 * at least one provider row is ok and none says "not configured".
 */
export async function tirionReady(exec: Exec = defaultExec, bin = "tirion"): Promise<{ ready: boolean; detail: string }> {
  const r = await exec(bin, ["doctor", "--json"], { timeoutMs: 90_000 });
  if (r.spawnError) return { ready: false, detail: "tirion is not installed" };
  try {
    const doc = JSON.parse(r.stdout) as { data?: { checks?: { name: string; status: string; detail?: string }[] } };
    const providers = (doc.data?.checks ?? []).filter((c) => c.name.startsWith("provider:"));
    if (providers.length === 0) return { ready: false, detail: "no provider rows in tirion doctor" };
    const bad = providers.find((c) => c.status !== "ok" && /not configured|credential/i.test(c.detail ?? ""));
    if (bad) return { ready: false, detail: `${bad.name}: ${bad.detail ?? bad.status}` };
    return providers.some((c) => c.status === "ok") ? { ready: true, detail: providers.map((c) => c.name).join(", ") } : { ready: false, detail: "no provider is ok" };
  } catch {
    return { ready: false, detail: `tirion doctor gave no JSON (exit ${r.code})` };
  }
}

/** Pull the first JSON object out of a model's last message. */
export function lastJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the last message");
  return JSON.parse(text.slice(start, end + 1));
}
