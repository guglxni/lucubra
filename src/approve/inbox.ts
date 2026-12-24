/**
 * The merge approval inbox.
 *
 * The night may prepare a pull request, but only this module can approve one.
 * Requests and their one-call grants live in Omega's permission store. The
 * approval command is the only caller that records a decision, and it does so
 * only after a person at a terminal has confirmed the pull request.
 */
import { join } from "node:path";
import { z } from "zod";
import {
  FilePermissionStore,
  PermissionController,
  type AgentSpec,
  type JsonObject,
  type PermissionGrantRecord,
  type PermissionRequestRecord,
  type RuntimeContext,
  type ToolApprovalRequest,
} from "@future-agi/omega-core";
import { idempotencyKey } from "../contracts.ts";
import { defaultGateFetch, gateStatusFromResponse, gateUrl, SONAR_CLOUD, type GateFetch } from "../verify/gate.ts";
import { defaultExec, type Exec, type ExecResult } from "../util/exec.ts";
import { systemBin } from "../util/bin.ts";

export const MERGE_TOOL = "merge_pull_request";
export const MERGE_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const NEW_HEAD_REASON = "a newer commit replaced it";

const AGENT: AgentSpec = {
  id: "lucubra-merge-inbox",
  name: "Lucubra merge inbox",
  instructions: "Hold one exact pull request merge for a person to approve.",
  model: "none",
  tools: [],
};

export interface MergeApprovalArguments {
  owner: string;
  repo: string;
  pullRequest: number;
  headSha: string;
  findingId: string;
  package: string;
  version: string;
  gate: string;
  nightId: string;
}

export type NowInput = Date | number | string | (() => Date | number | string);

export interface ApprovalInbox extends PermissionController {
  /** The controller itself, for callers that prefer an explicit name. */
  readonly controller: PermissionController;
  /** The JSON file holding requests and grants. */
  readonly path: string;
}

export type ApprovalInboxLike = PermissionController | { readonly controller: PermissionController };

export interface MergeGateRequest {
  owner: string;
  repo: string;
  pullRequest: number;
  headSha: string;
}

export interface MergeGateObservation {
  status?: string;
  headSha?: string;
}

export type MergeGateReader = (request: MergeGateRequest) => Promise<unknown> | unknown;

export interface ApproveMergeDeps {
  exec?: Exec;
  gate?: MergeGateReader;
  now?: NowInput;
  /** Explicit gh binary. With an injected exec and no ghBin, the fake sees "gh". */
  ghBin?: string;
}

export interface MergeOutcome {
  merged: boolean;
  reason: string;
}

function controllerOf(inbox: ApprovalInboxLike): PermissionController {
  if (inbox instanceof PermissionController) return inbox;
  return inbox.controller;
}

function dateFrom(value: NowInput | undefined): Date {
  const resolved = typeof value === "function" ? value() : value;
  if (resolved instanceof Date) return new Date(resolved.getTime());
  if (typeof resolved === "number") return new Date(resolved);
  if (typeof resolved === "string") return new Date(resolved);
  return new Date();
}

function iso(value: Date): string {
  if (Number.isNaN(value.getTime())) throw new Error("invalid approval time");
  return value.toISOString();
}

/**
 * Open the durable Omega permission inbox at `.omega/approvals.json`.
 *
 * The controller's own timer is disabled because Lucubra supplies the time at
 * each operation. That keeps an injected `now` authoritative in tests and
 * makes a request expire exactly seven days after it was queued.
 */
export function openInbox(root = "."): ApprovalInbox {
  const path = join(root, ".omega", "approvals.json");
  const store = new FilePermissionStore(path);
  const controller = new PermissionController(store, { requestTtlMs: Number.POSITIVE_INFINITY });
  Object.defineProperties(controller, {
    controller: { value: controller, enumerable: false },
    path: { value: path, enumerable: false },
  });
  return controller as ApprovalInbox;
}

function mergeArgumentsObject(input: MergeApprovalArguments): JsonObject {
  return {
    owner: input.owner,
    repo: input.repo,
    pullRequest: input.pullRequest,
    headSha: input.headSha,
    findingId: input.findingId,
    package: input.package,
    version: input.version,
    gate: input.gate,
    nightId: input.nightId,
  };
}

function validOwnerRepo(value: string): boolean {
  return value.length > 0 && !value.includes("/") && !value.includes("\\") && !/\s/.test(value);
}

function validateQueueInput(input: MergeApprovalArguments): void {
  if (!validOwnerRepo(input.owner)) throw new Error("owner must be one GitHub owner name");
  if (!validOwnerRepo(input.repo)) throw new Error("repo must be one GitHub repository name");
  if (!Number.isInteger(input.pullRequest) || input.pullRequest <= 0) throw new Error("pullRequest must be a positive integer");
  if (!/^[a-f0-9]{40}$/.test(input.headSha)) throw new Error("headSha must be a full 40 character lowercase git commit hash");
  if (input.gate !== "OK") throw new Error(`merge approval needs gate OK, got ${input.gate}`);
  if (!input.findingId) throw new Error("findingId is required");
  if (!input.package) throw new Error("package is required");
  if (!input.version) throw new Error("version is required");
  if (!input.nightId) throw new Error("nightId is required");
}

function runtimeContext(input: MergeApprovalArguments): RuntimeContext {
  const idem = idempotencyKey(input.findingId, input.headSha);
  const workspace = `${input.owner}/${input.repo}`;
  return {
    runId: `merge-run:${idem}`,
    traceId: `merge-trace:${idem}`,
    sessionId: `merge-session:${workspace}#${input.pullRequest}`,
    agent: AGENT,
    userId: "lucubra",
    workspaceId: workspace,
  };
}

function approvalFor(input: MergeApprovalArguments): ToolApprovalRequest {
  const idem = idempotencyKey(input.findingId, input.headSha);
  return {
    id: `merge-approval:${idem}`,
    toolName: MERGE_TOOL,
    callId: idem,
    arguments: mergeArgumentsObject(input),
    reason: `merge ${input.owner}/${input.repo}#${input.pullRequest} at ${input.headSha} for ${input.findingId}`,
    risk: "high",
    annotations: { risk: "high", destructive: true },
  };
}

function samePullRequest(record: PermissionRequestRecord, input: MergeApprovalArguments): boolean {
  if (record.toolName !== MERGE_TOOL) return false;
  const args = record.arguments;
  return (
    args["owner"] === input.owner &&
    args["repo"] === input.repo &&
    args["pullRequest"] === input.pullRequest
  );
}

function expiresAtMs(record: PermissionRequestRecord): number | null {
  const explicit = typeof record.expiresAt === "string" ? Date.parse(record.expiresAt) : Number.NaN;
  if (Number.isFinite(explicit)) return explicit;
  const requested = Date.parse(record.requestedAt);
  return Number.isFinite(requested) ? requested + MERGE_REQUEST_TTL_MS : null;
}

/** Mark requests expired as of the caller's clock, not the machine's clock. */
async function expireRequestsAsOf(controller: PermissionController, now: Date): Promise<void> {
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) throw new Error("invalid approval time");
  const pending = await controller.store.listRequests({ status: "pending" });
  for (const request of pending) {
    const expires = expiresAtMs(request);
    if (expires === null || nowMs < expires) continue;
    await controller.store.updateRequest(request.id, {
      status: "expired",
      decidedAt: now.toISOString(),
      decisionReason: "expired after 7 days",
    });
  }
}

/**
 * Queue one exact merge. The same pull request and commit returns the existing
 * request. A different commit replaces the old pending request.
 */
export async function queueMerge(
  inbox: ApprovalInboxLike,
  input: MergeApprovalArguments,
  now: NowInput = new Date(),
): Promise<PermissionRequestRecord> {
  validateQueueInput(input);
  const controller = controllerOf(inbox);
  const nowDate = dateFrom(now);
  const timestamp = iso(nowDate);
  await expireRequestsAsOf(controller, nowDate);

  const all = await controller.store.listRequests({ toolName: MERGE_TOOL });
  const samePr = all.filter((record) => samePullRequest(record, input));
  const sameHead = samePr.filter((record) => record.arguments["headSha"] === input.headSha);
  const existing = sameHead.find((record) => record.status === "pending") ?? sameHead.find((record) => record.status === "approved");
  if (existing) return existing;

  for (const old of samePr) {
    if (old.status === "pending") await rejectMerge(controller, old.id, NEW_HEAD_REASON);
  }

  const known = new Set(all.map((record) => record.id));
  const metadata: JsonObject = {
    idempotencyKey: idempotencyKey(input.findingId, input.headSha),
    queuedAt: timestamp,
  };
  const request = await controller.requestFromToolApproval(approvalFor(input), runtimeContext(input), metadata);
  if (known.has(request.id)) return request;

  // requestFromToolApproval stamps the machine clock. Replace that stamp with
  // the caller's clock so the seven-day TTL is deterministic and auditable.
  const stored: PermissionRequestRecord = {
    ...request,
    requestedAt: timestamp,
    updatedAt: timestamp,
    expiresAt: new Date(nowDate.getTime() + MERGE_REQUEST_TTL_MS).toISOString(),
  };
  await controller.store.createRequest(stored);
  return stored;
}

/** List every request in the inbox, oldest first, including decided ones. */
export async function listInbox(
  inbox: ApprovalInboxLike,
  now?: NowInput,
): Promise<PermissionRequestRecord[]> {
  const controller = controllerOf(inbox);
  if (now !== undefined) await expireRequestsAsOf(controller, dateFrom(now));
  return controller.store.listRequests();
}

/** Reject one pending request with the reviewer's reason. */
export async function rejectMerge(
  inbox: ApprovalInboxLike,
  id: string,
  reason: string,
): Promise<PermissionRequestRecord> {
  const result = await controllerOf(inbox).reject(id, { reviewerId: "lucubra-approvals", reason });
  return result.request;
}

export function parseMergeArguments(value: JsonObject): MergeApprovalArguments | null {
  const owner = value["owner"];
  const repo = value["repo"];
  const pullRequest = value["pullRequest"];
  const headSha = value["headSha"];
  const findingId = value["findingId"];
  const pkg = value["package"];
  const version = value["version"];
  const gate = value["gate"];
  const nightId = value["nightId"];
  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    typeof pullRequest !== "number" ||
    !Number.isInteger(pullRequest) ||
    pullRequest <= 0 ||
    typeof headSha !== "string" ||
    typeof findingId !== "string" ||
    typeof pkg !== "string" ||
    typeof version !== "string" ||
    typeof gate !== "string" ||
    typeof nightId !== "string"
  ) {
    return null;
  }
  if (!validOwnerRepo(owner) || !validOwnerRepo(repo) || !/^[a-f0-9]{40}$/.test(headSha)) return null;
  return { owner, repo, pullRequest, headSha, findingId, package: pkg, version, gate, nightId };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function execFailure(result: ExecResult): string {
  if (result.spawnError) return result.spawnError;
  if (result.timedOut) return "gh timed out";
  const detail = result.stderr.trim() || result.stdout.trim();
  return detail || `gh exited ${result.code === null ? "without an exit code" : result.code}`;
}

function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function pullRequestKey(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function sonarEntryFor(raw: Record<string, unknown>, pullRequest: number): Record<string, unknown> | null {
  const entries = raw["pullRequests"];
  if (!Array.isArray(entries)) return null;
  for (const value of entries) {
    const entry = objectOf(value);
    if (entry && pullRequestKey(entry["key"]) === String(pullRequest)) return entry;
  }
  return null;
}

/**
 * Accept the small shapes a gate reader may return. A status without a commit
 * is deliberately not enough: the caller must refuse it.
 */
export function normalizeGateObservation(raw: unknown, pullRequest?: number): MergeGateObservation {
  if (typeof raw === "string") {
    try {
      return normalizeGateObservation(JSON.parse(raw), pullRequest);
    } catch {
      return { status: raw };
    }
  }
  const root = objectOf(raw);
  if (!root) return {};
  let source = root;
  if (pullRequest !== undefined && Array.isArray(root["pullRequests"])) {
    const entry = sonarEntryFor(root, pullRequest);
    if (!entry) return {};
    source = entry;
  }

  let status = stringValue(source["qualityGateStatus"]) ?? stringValue(source["gate"]);
  const statusField = source["status"];
  if (status === undefined && typeof statusField === "string") status = statusField;
  if (status === undefined) {
    const statusObject = objectOf(statusField);
    status = statusObject ? stringValue(statusObject["qualityGateStatus"]) : undefined;
  }
  if (status === undefined) {
    const projectStatus = objectOf(source["projectStatus"]);
    status = projectStatus ? stringValue(projectStatus["status"]) : undefined;
  }
  if (status === undefined && source["ok"] === true) status = "OK";
  if (status === undefined && source["pass"] === true) status = "OK";

  let headSha =
    stringValue(source["headSha"]) ??
    stringValue(source["commitSha"]) ??
    stringValue(source["revision"]) ??
    stringValue(source["sha"]);
  const commit = source["commit"];
  if (headSha === undefined && typeof commit === "string") headSha = commit;
  if (headSha === undefined) {
    const commitObject = objectOf(commit);
    headSha = commitObject ? stringValue(commitObject["sha"]) : undefined;
  }
  if (headSha === undefined) {
    const head = source["head"];
    if (typeof head === "string") {
      headSha = head;
    } else {
      const headObject = objectOf(head);
      headSha = headObject ? stringValue(headObject["sha"]) ?? stringValue(headObject["headSha"]) : undefined;
    }
  }
  return { ...(status !== undefined ? { status } : {}), ...(headSha !== undefined ? { headSha } : {}) };
}

const SonarCommit = z.union([z.string(), z.object({ sha: z.string() }).passthrough()]);

const SonarPullRequestList = z
  .object({
    pullRequests: z.array(
      z
        .object({
          key: z.union([z.string(), z.number()]),
          status: z.object({ qualityGateStatus: z.string() }).passthrough().optional(),
          qualityGateStatus: z.string().optional(),
          commit: SonarCommit.optional(),
          headSha: z.string().optional(),
          revision: z.string().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

type SonarPullRequestEntry = z.infer<typeof SonarPullRequestList>["pullRequests"][number];

/** URL of the SonarQube Web API call that names a pull request's analysed commit. */
export function pullRequestListUrl(projectKey: string, base = SONAR_CLOUD): string {
  const query = new URLSearchParams({ project: projectKey });
  return `${base}/api/project_pull_requests/list?${query}`;
}

export interface ReadPullRequestGateOptions {
  projectKey: string;
  pullRequest: number;
  token?: string;
  fetchText?: GateFetch;
  base?: string;
}

/**
 * Read SonarQube's pull request list. The list is the API that can tie the
 * quality gate to the analysed commit, unlike qualitygates/project_status.
 */
export async function readSonarPullRequestGate(options: ReadPullRequestGateOptions): Promise<MergeGateObservation> {
  const fetchText = options.fetchText ?? defaultGateFetch;

  let status: string | undefined;
  let statusFailure = "";
  try {
    const rawStatus = await fetchText(gateUrl(options.projectKey, options.pullRequest, options.base), options.token);
    status = gateStatusFromResponse(rawStatus);
  } catch (error) {
    statusFailure = error instanceof Error ? error.message : String(error);
  }

  let listFailure = "";
  let entry: SonarPullRequestEntry | undefined;
  try {
    const raw = await fetchText(pullRequestListUrl(options.projectKey, options.base), options.token);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new Error("invalid JSON");
    }
    const parsed = SonarPullRequestList.safeParse(json);
    if (!parsed.success) throw new Error("unexpected response shape");
    entry = parsed.data.pullRequests.find((candidate) => String(candidate.key) === String(options.pullRequest));
  } catch (error) {
    listFailure = error instanceof Error ? error.message : String(error);
  }

  if (status === undefined && entry === undefined) {
    throw new Error(
      `SonarQube pull request gate could not be read: qualitygates/project_status ${statusFailure || "failed"}; ` +
        `api/project_pull_requests/list ${listFailure || "did not name this pull request"}`,
    );
  }
  if (entry === undefined) return { status: status ?? "NONE" };

  const listStatus = entry.status?.qualityGateStatus ?? entry.qualityGateStatus;
  const commit = entry.commit;
  const headSha = typeof commit === "string" ? commit : commit?.sha ?? entry.headSha ?? entry.revision;
  // Both answers must be green when both APIs provide one. A missing commit is
  // returned as an absent headSha so the caller refuses rather than guessing.
  let combined: string;
  if (status === undefined) combined = listStatus ?? "NONE";
  else if (listStatus === undefined || (status === "OK" && listStatus === "OK")) combined = status;
  else combined = status !== "OK" ? status : listStatus;
  return { status: combined, ...(headSha !== undefined ? { headSha } : {}) };
}

export function sonarPullRequestGateReader(
  options: Omit<ReadPullRequestGateOptions, "pullRequest">,
): MergeGateReader {
  return (request) => readSonarPullRequestGate({ ...options, pullRequest: request.pullRequest });
}

function sameRepository(owner: string, repo: string, raw: Record<string, unknown>): { ok: boolean; reason?: string } {
  if (raw["isCrossRepository"] === true) return { ok: false, reason: "its head is in a fork" };

  const head = objectOf(raw["head"]);
  const headRepo = head ? objectOf(head["repo"]) : null;
  const headRepository = objectOf(raw["headRepository"]);
  const headRepositoryOwner = objectOf(raw["headRepositoryOwner"]);
  const repoName =
    stringValue(headRepo?.["name"]) ??
    stringValue(headRepository?.["name"]);
  const ownerName =
    stringValue(objectOf(headRepo?.["owner"])?.["login"]) ??
    stringValue(objectOf(headRepository?.["owner"])?.["login"]) ??
    stringValue(headRepositoryOwner?.["login"]);
  const fullName = stringValue(headRepo?.["full_name"]) ?? stringValue(headRepo?.["nameWithOwner"]) ?? stringValue(headRepository?.["nameWithOwner"]);
  const expected = `${owner}/${repo}`.toLowerCase();
  if (fullName !== undefined) {
    return fullName.toLowerCase() === expected ? { ok: true } : { ok: false, reason: `its head repository is ${fullName}` };
  }
  if (repoName !== undefined && ownerName !== undefined) {
    const actual = `${ownerName}/${repoName}`;
    return actual.toLowerCase() === expected ? { ok: true } : { ok: false, reason: `its head repository is ${actual}` };
  }
  // gh's isCrossRepository is authoritative when it does not provide the
  // repository fields. A provided repository is always checked above.
  if (raw["isCrossRepository"] === false) return { ok: true };
  return { ok: false, reason: "its head repository cannot be verified" };
}

function validatePullRequest(raw: unknown, args: MergeApprovalArguments): string | null {
  const pr = objectOf(raw);
  if (!pr) return "GitHub returned an unreadable pull request";
  const state = (stringValue(pr["state"]) ?? "").toLowerCase();
  if (state !== "open") return `pull request ${args.pullRequest} is not open`;
  if (pr["merged"] === true) return `pull request ${args.pullRequest} is already merged`;
  if (pr["draft"] === true || pr["isDraft"] === true) return `pull request ${args.pullRequest} is a draft`;
  const baseObject = objectOf(pr["base"]);
  const base = stringValue(baseObject?.["ref"]) ?? stringValue(pr["baseRefName"]);
  if (base !== "main") return `pull request ${args.pullRequest} targets ${base ?? "an unknown branch"}, not main`;
  const head = objectOf(pr["head"]);
  const headSha = stringValue(head?.["sha"]) ?? stringValue(pr["headRefOid"]);
  if (headSha !== args.headSha) {
    return `pull request ${args.pullRequest} head is ${headSha ?? "unknown"}, not approved ${args.headSha}`;
  }
  const repository = sameRepository(args.owner, args.repo, pr);
  if (!repository.ok) return `pull request ${args.pullRequest} is not from ${args.owner}/${args.repo}: ${repository.reason}`;
  return null;
}

async function readGithubPullRequest(
  exec: Exec,
  gh: string,
  args: MergeApprovalArguments,
): Promise<{ ok: true; raw: unknown } | { ok: false; reason: string }> {
  const apiArgs = ["api", `repos/${args.owner}/${args.repo}/pulls/${args.pullRequest}`];
  let first: ExecResult | undefined;
  let firstFailure = "";
  try {
    first = await exec(gh, apiArgs, { timeoutMs: 2 * 60_000 });
  } catch (error) {
    firstFailure = errorMessage(error);
  }
  if (first && first.code === 0 && !first.spawnError && !first.timedOut) {
    try {
      const parsed: unknown = JSON.parse(first.stdout);
      const record = objectOf(parsed);
      if (record && record["state"] !== undefined &&
        (record["base"] !== undefined || record["baseRefName"] !== undefined) &&
        (record["head"] !== undefined || record["headRefOid"] !== undefined)) {
        const head = objectOf(record["head"]);
        const hasRepository =
          (head !== null && head["repo"] !== undefined) ||
          record["headRepository"] !== undefined ||
          record["isCrossRepository"] !== undefined;
        if (hasRepository) return { ok: true, raw: parsed };
      }
    } catch {
      // Fall through to the gh CLI form, which some gh versions answer more reliably.
    }
  } else if (first) {
    firstFailure = execFailure(first);
  }
  const viewArgs = [
    "pr",
    "view",
    String(args.pullRequest),
    "--repo",
    `${args.owner}/${args.repo}`,
    "--json",
    "state,isDraft,baseRefName,headRefOid,headRepository,headRepositoryOwner,isCrossRepository",
  ];
  let second: ExecResult = { code: null, stdout: "", stderr: "" };
  try {
    second = await exec(gh, viewArgs, { timeoutMs: 2 * 60_000 });
  } catch (error) {
    return { ok: false, reason: `GitHub pull request lookup failed: ${errorMessage(error)}` };
  }
  if (second.code !== 0 || second.spawnError || second.timedOut) {
    const detail = execFailure(second);
    return {
      ok: false,
      reason: `GitHub pull request lookup failed: ${detail}${firstFailure && firstFailure !== detail ? ` (api: ${firstFailure})` : ""}`,
    };
  }
  try {
    return { ok: true, raw: JSON.parse(second.stdout) };
  } catch {
    return { ok: false, reason: "GitHub pull request lookup returned invalid JSON" };
  }
}

function ghBinary(deps: ApproveMergeDeps): string {
  if (deps.ghBin) return deps.ghBin;
  // An injected test double need not have gh installed. The real runner uses
  // the fixed system folders, never PATH.
  if (deps.exec && deps.exec !== defaultExec) return "gh";
  return systemBin("gh");
}

async function revokeGrants(controller: PermissionController, grants: readonly PermissionGrantRecord[]): Promise<string[]> {
  const failures: string[] = [];
  for (const grant of grants) {
    try {
      await controller.revokeGrant(grant.id, "one-use merge grant consumed");
    } catch (error) {
      failures.push(`${grant.id}: ${errorMessage(error)}`);
    }
  }
  return failures;
}

/**
 * Approve and merge one request. Checks run in order and stop at the first
 * failure. A merge is only attempted after GitHub and SonarQube both confirm
 * the exact approved commit. The grant is one use and is revoked even when gh
 * fails.
 */
export async function approveMerge(
  inbox: ApprovalInboxLike,
  id: string,
  deps: ApproveMergeDeps = {},
): Promise<MergeOutcome> {
  const controller = controllerOf(inbox);
  const nowDate = dateFrom(deps.now);
  if (Number.isNaN(nowDate.getTime())) return { merged: false, reason: "invalid approval time" };
  try {
    await expireRequestsAsOf(controller, nowDate);
  } catch (error) {
    return { merged: false, reason: `could not check request expiry: ${errorMessage(error)}` };
  }

  let request: PermissionRequestRecord | undefined;
  try {
    request = await controller.store.getRequest(id);
  } catch (error) {
    return { merged: false, reason: `could not read permission request ${id}: ${errorMessage(error)}` };
  }
  if (!request) return { merged: false, reason: `permission request ${id} does not exist` };
  if (request.status === "expired") return { merged: false, reason: `permission request ${id} has expired` };
  if (request.status !== "pending") {
    return { merged: false, reason: `permission request ${id} is ${request.status}, not pending` };
  }
  const expires = expiresAtMs(request);
  if (expires !== null && nowDate.getTime() >= expires) {
    return { merged: false, reason: `permission request ${id} has expired` };
  }
  if (request.toolName !== MERGE_TOOL) {
    return { merged: false, reason: `permission request ${id} is for ${request.toolName}, not ${MERGE_TOOL}` };
  }
  const args = parseMergeArguments(request.arguments);
  if (!args) return { merged: false, reason: `permission request ${id} has invalid merge arguments` };
  if (args.gate !== "OK") return { merged: false, reason: `permission request ${id} was not queued with gate OK` };

  const exec = deps.exec ?? defaultExec;
  let gh: string;
  try {
    gh = ghBinary(deps);
  } catch (error) {
    return { merged: false, reason: `cannot find gh: ${errorMessage(error)}` };
  }

  const pull = await readGithubPullRequest(exec, gh, args);
  if (!pull.ok) return { merged: false, reason: pull.reason };
  const pullFailure = validatePullRequest(pull.raw, args);
  if (pullFailure) return { merged: false, reason: pullFailure };

  const gateReader = deps.gate;
  if (!gateReader) return { merged: false, reason: "no SonarQube gate reader is configured" };
  let gateRaw: unknown = undefined;
  try {
    gateRaw = await gateReader({ owner: args.owner, repo: args.repo, pullRequest: args.pullRequest, headSha: args.headSha });
  } catch (error) {
    return { merged: false, reason: `SonarQube gate check failed: ${errorMessage(error)}` };
  }
  const gate = normalizeGateObservation(gateRaw, args.pullRequest);
  if (gate.status !== "OK") {
    return { merged: false, reason: `SonarQube gate for pull request ${args.pullRequest} is ${gate.status ?? "unknown"}, not OK` };
  }
  if (gate.headSha === undefined) {
    return { merged: false, reason: `SonarQube gate for pull request ${args.pullRequest} cannot be tied to a commit` };
  }
  if (gate.headSha !== args.headSha) {
    return {
      merged: false,
      reason: `SonarQube gate is for commit ${gate.headSha}, not approved head ${args.headSha}`,
    };
  }

  let grants: readonly PermissionGrantRecord[] = [];
  try {
    const decision = await controller.approve(id, {
      reviewerId: "lucubra-approvals",
      reason: "approved the exact pull request merge for one call",
      argumentScope: "exact",
    });
    grants = decision.grants;
  } catch (error) {
    return { merged: false, reason: `could not record approval: ${errorMessage(error)}` };
  }

  let merged = false;
  let reason = "";
  try {
    const mergeArgs = [
      "pr",
      "merge",
      String(args.pullRequest),
      "--repo",
      `${args.owner}/${args.repo}`,
      "--merge",
      "--match-head-commit",
      args.headSha,
    ];
    const result = await exec(gh, mergeArgs, { timeoutMs: 2 * 60_000 });
    if (result.code === 0 && !result.spawnError && !result.timedOut) {
      merged = true;
      reason = `merged pull request ${args.pullRequest} at ${args.headSha}`;
    } else {
      reason = `merge failed: ${execFailure(result)}`;
    }
  } catch (error) {
    reason = `merge failed: ${errorMessage(error)}`;
  } finally {
    const failures = await revokeGrants(controller, grants);
    if (failures.length) reason += `; could not revoke grant ${failures.join(", ")}`;
  }
  if (!merged) {
    // The approval was used up by the failed call. The request waits again, so a person can retry; it approves nothing by itself.
    try {
      await controller.store.updateRequest(id, { status: "pending", decisionReason: reason });
    } catch (error) {
      reason += `; could not put the request back: ${errorMessage(error)}`;
    }
  }
  return { merged, reason };
}
