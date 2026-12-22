/** A small, injectable process runner so oracles and tools can be tested without spawning. */
import { spawn } from "node:child_process";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the program could not start (for example not installed). */
  spawnError?: string;
  timedOut?: boolean;
}

export type Exec = (cmd: string, args: string[], opts?: { cwd?: string; timeoutMs?: number; env?: Record<string, string> }) => Promise<ExecResult>;

export const defaultExec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, opts.timeoutMs) : null;
    child.stdout.on("data", (d) => { if (stdout.length < 64 * 1024 * 1024) stdout += d; });
    child.stderr.on("data", (d) => { if (stderr.length < 4 * 1024 * 1024) stderr += d; });
    child.on("error", (err) => { if (timer) clearTimeout(timer); resolve({ code: null, stdout, stderr, spawnError: err.message }); });
    child.on("close", (code) => { if (timer) clearTimeout(timer); resolve({ code, stdout, stderr, ...(timedOut ? { timedOut } : {}) }); });
  });
