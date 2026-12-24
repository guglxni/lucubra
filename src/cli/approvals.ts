/**
 * `lucubra approvals`: list, reject, or interactively approve one merge.
 *
 * Approval needs a terminal and a typed pull request number. There is no --yes
 * flag, and the night never calls this command.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./commands.ts";
import {
  approveMerge,
  listInbox,
  openInbox,
  parseMergeArguments,
  rejectMerge,
  sonarPullRequestGateReader,
  type MergeGateReader,
  type NowInput,
} from "../approve/inbox.ts";
import { confinePath } from "../util/safe-path.ts";
import type { Exec } from "../util/exec.ts";

export const APPROVALS_USAGE = `usage: lucubra approvals <list|approve|reject> [id] [options]
  list                         show merge approval requests
  approve <id>                 approve one exact merge after typing its pull request number
  reject <id> --reason <text>  reject one pending request
  --root <path>                repo root holding .omega/approvals.json (default: .)
  (approve needs an interactive terminal on stdin; there is no --yes flag)`;

type Input = NodeJS.ReadableStream & { isTTY?: boolean };
type Output = { write(text: string): unknown };

export interface ApprovalsCommandDeps {
  /** Injected terminal input for tests. */
  stdin?: Input;
  /** Alias for stdin. */
  input?: Input;
  /** Overrides the input stream's TTY flag. */
  isTTY?: boolean;
  /** Injected output for tests. */
  stdout?: Output;
  /** Alias for stdout. */
  output?: Output;
  stderr?: Output;
  exec?: Exec;
  gate?: MergeGateReader;
  now?: NowInput;
  ghBin?: string;
}

function line(output: Output, text: string): void {
  output.write(`${text}\n`);
}

function nowDate(value: NowInput | undefined): Date {
  const resolved = typeof value === "function" ? value() : value;
  if (resolved instanceof Date) return new Date(resolved.getTime());
  if (typeof resolved === "number") return new Date(resolved);
  if (typeof resolved === "string") return new Date(resolved);
  return new Date();
}

function defaultGateReader(root: string): MergeGateReader {
  try {
    const config = loadConfig(join(root, "lucubra.config.json"));
    const projectKey = config.sonar?.projectKey;
    if (!projectKey) return () => ({ status: "NONE" });
    const token = process.env["SONARQUBE_TOKEN"]?.trim();
    return sonarPullRequestGateReader({ projectKey, ...(token ? { token } : {}) });
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

/** Read one typed line. The TTY check lives in the caller. */
function askLine(input: Input, output: Output, prompt: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let value = "";
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      input.pause();
    };
    const finish = () => {
      if (done) return;
      cleanup();
      output.write("\n");
      resolve(value);
    };
    const cancel = () => {
      if (done) return;
      cleanup();
      output.write("\n");
      reject(new Error("approval cancelled"));
    };
    const onData = (chunk: string | Buffer) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const char of text) {
        if (char === "\u0003") {
          cancel();
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        if (char < " " && char !== "\t") continue;
        value += char;
      }
    };
    const onEnd = () => finish();
    const onError = (error: Error) => {
      if (done) return;
      cleanup();
      reject(error);
    };
    output.write(prompt);
    input.on("data", onData);
    input.once("end", onEnd);
    input.once("error", onError);
    input.resume();
  });
}

export async function approvalsCommand(argv: string[], deps: ApprovalsCommandDeps = {}): Promise<number> {
  const stdout: Output = deps.stdout ?? deps.output ?? {
    write(text: string): boolean {
      if (text.endsWith("\n")) console.log(text.slice(0, -1));
      else process.stdout.write(text);
      return true;
    },
  };
  const stderr: Output = deps.stderr ?? {
    write(text: string): boolean {
      if (text.endsWith("\n")) console.error(text.slice(0, -1));
      else process.stderr.write(text);
      return true;
    },
  };
  let values: { root?: string; reason?: string; help?: boolean } = {};
  let positionals: string[] = [];
  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        root: { type: "string", default: "." },
        reason: { type: "string" },
        help: { type: "boolean", default: false },
      },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    line(stderr, error instanceof Error ? error.message : String(error));
    line(stderr, APPROVALS_USAGE);
    return 2;
  }

  const [action, id, extra] = positionals;
  if (values.help === true || action === "help") {
    line(stdout, APPROVALS_USAGE);
    return 0;
  }
  if (action === undefined) {
    line(stdout, APPROVALS_USAGE);
    return 2;
  }
  if (action !== "list" && action !== "approve" && action !== "reject") {
    line(stderr, `unknown approvals command: ${action}`);
    line(stderr, APPROVALS_USAGE);
    return 2;
  }
  if (action !== "list" && (!id || extra !== undefined)) {
    line(stderr, `approvals ${action} needs exactly one request id`);
    return 2;
  }
  if (action === "reject" && !values.reason?.trim()) {
    line(stderr, "approvals reject needs --reason <text>");
    return 2;
  }

  let root: string;
  try {
    root = confinePath(values.root ?? ".", "--root");
  } catch (error) {
    line(stderr, error instanceof Error ? error.message : String(error));
    return 2;
  }

  const inbox = openInbox(root);
  if (action === "list") {
    const requests = await listInbox(inbox, deps.now ?? new Date());
    if (requests.length === 0) {
      line(stdout, "no approval requests");
      return 0;
    }
    for (const request of requests) {
      const args = parseMergeArguments(request.arguments);
      const subject = args ? `${args.owner}/${args.repo}#${args.pullRequest} ${args.headSha} ${args.package}@${args.version} gate ${args.gate}` : request.reason;
      line(stdout, `${request.id}  ${request.status}  ${subject}`);
    }
    return 0;
  }

  if (action === "reject") {
    try {
      const request = await rejectMerge(inbox, id!, values.reason!);
      line(stdout, `${request.id}  ${request.status}  ${request.decisionReason ?? ""}`);
      return 0;
    } catch (error) {
      line(stderr, error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  const input = deps.stdin ?? deps.input ?? process.stdin;
  const isTTY = deps.isTTY ?? input.isTTY === true;
  if (!isTTY) {
    line(stderr, "approvals approve needs an interactive terminal on stdin");
    return 1;
  }

  const current = nowDate(deps.now);
  if (Number.isNaN(current.getTime())) {
    line(stderr, "invalid approval time");
    return 1;
  }
  // Apply the same seven-day expiry as approveMerge before showing the prompt.
  await listInbox(inbox, current);
  const request = await inbox.store.getRequest(id!);
  if (!request) {
    line(stderr, `permission request ${id} does not exist`);
    return 1;
  }
  if (request.status !== "pending") {
    line(stderr, `permission request ${id} is ${request.status}, not pending`);
    return 1;
  }
  if (request.toolName !== "merge_pull_request") {
    line(stderr, `permission request ${id} is for ${request.toolName}, not merge_pull_request`);
    return 1;
  }
  const args = parseMergeArguments(request.arguments);
  if (!args) {
    line(stderr, `permission request ${id} has invalid merge arguments`);
    return 1;
  }

  line(stdout, `pull request: ${args.owner}/${args.repo}#${args.pullRequest}`);
  line(stdout, `commit: ${args.headSha}`);
  line(stdout, `package: ${args.package}@${args.version}`);
  line(stdout, `gate: ${args.gate}`);

  let answer: string;
  try {
    answer = await askLine(input, stdout, "type the pull request number to approve: ");
  } catch (error) {
    line(stderr, error instanceof Error ? error.message : String(error));
    return 1;
  }
  if (answer.trim() !== String(args.pullRequest)) {
    line(stderr, `pull request number did not match ${args.pullRequest}; nothing approved`);
    return 1;
  }

  const gate = deps.gate ?? defaultGateReader(root);
  const result = await approveMerge(inbox, id!, {
    ...(deps.exec ? { exec: deps.exec } : {}),
    gate,
    now: deps.now ?? (() => new Date()),
    ...(deps.ghBin ? { ghBin: deps.ghBin } : {}),
  });
  line(result.merged ? stdout : stderr, result.reason);
  return result.merged ? 0 : 1;
}
