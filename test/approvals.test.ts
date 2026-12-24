import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  approveMerge,
  listInbox,
  MERGE_REQUEST_TTL_MS,
  MERGE_TOOL,
  NEW_HEAD_REASON,
  openInbox,
  pullRequestListUrl,
  queueMerge,
  readSonarPullRequestGate,
  rejectMerge,
} from "../src/approve/inbox.ts";
import { approvalsCommand } from "../src/cli/approvals.ts";
import type { Exec, ExecResult } from "../src/util/exec.ts";

const HEAD = "a".repeat(40);
const OTHER_HEAD = "b".repeat(40);
const NOW = new Date("2026-12-23T01:00:00.000Z");
const INPUT = {
  owner: "guglxni",
  repo: "lucubra",
  pullRequest: 7,
  headSha: HEAD,
  findingId: "GHSA-test-test",
  package: "lodash",
  version: "4.17.21",
  gate: "OK",
  nightId: "night-2026-12-23",
};

function newInbox() {
  const root = mkdtempSync(join(tmpdir(), "lc-approvals-"));
  return { root, inbox: openInbox(root) };
}

function pullRequest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: "open",
    draft: false,
    base: { ref: "main" },
    head: {
      sha: HEAD,
      repo: { name: "lucubra", owner: { login: "guglxni" }, full_name: "guglxni/lucubra" },
    },
    ...overrides,
  };
}

interface FakeExecOptions {
  pull?: unknown;
  merge?: ExecResult;
}

function fakeExec(options: FakeExecOptions = {}) {
  const calls: { cmd: string; args: string[] }[] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    if (args[0] === "api" || (args[0] === "pr" && args[1] === "view")) {
      return { code: 0, stdout: JSON.stringify(options.pull ?? pullRequest()), stderr: "" };
    }
    if (args[0] === "pr" && args[1] === "merge") {
      return options.merge ?? { code: 0, stdout: "merged", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected gh args: ${args.join(" ")}` };
  };
  return { exec, calls };
}

const goodGate = async () => ({ status: "OK", headSha: HEAD });

function mergeCall(calls: { cmd: string; args: string[] }[]) {
  return calls.find((call) => call.args[0] === "pr" && call.args[1] === "merge");
}

function terminal() {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
  stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
  return { input, stdout, stderr, out: () => out, err: () => err };
}

describe("merge approval queue", () => {
  it("refuses a gate that is not OK", async () => {
    const { inbox } = newInbox();
    await expect(queueMerge(inbox, { ...INPUT, gate: "ERROR" }, NOW)).rejects.toThrow(/gate OK/);
  });

  it("refuses a short head commit", async () => {
    const { inbox } = newInbox();
    await expect(queueMerge(inbox, { ...INPUT, headSha: "a".repeat(39) }, NOW)).rejects.toThrow(/40 character/);
  });

  it("creates one pending request with exact arguments, high risk and a seven day expiry", async () => {
    const { inbox, root } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    expect(request).toMatchObject({
      status: "pending",
      toolName: MERGE_TOOL,
      risk: "high",
      arguments: INPUT,
      requestedAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + MERGE_REQUEST_TTL_MS).toISOString(),
    });
    // Omega encrypts the file, so read it back the way a restarted process would.
    expect(readFileSync(inbox.path, "utf8")).not.toContain(INPUT.headSha);
    expect(await listInbox(openInbox(root))).toHaveLength(1);
  });

  it("returns the same request when the same pull request and head are queued twice", async () => {
    const { inbox } = newInbox();
    const first = await queueMerge(inbox, INPUT, NOW);
    const second = await queueMerge(inbox, { ...INPUT, nightId: "another-night" }, NOW);
    expect(second.id).toBe(first.id);
    expect(await listInbox(inbox)).toHaveLength(1);
  });

  it("rejects the older pending request when a new head arrives", async () => {
    const { inbox } = newInbox();
    const first = await queueMerge(inbox, INPUT, NOW);
    const second = await queueMerge(inbox, { ...INPUT, headSha: OTHER_HEAD }, NOW);
    expect(second.id).not.toBe(first.id);
    const old = await inbox.store.getRequest(first.id);
    expect(old).toMatchObject({ status: "rejected", decisionReason: NEW_HEAD_REASON });
  });

  it("expires a request after seven days", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec, calls } = fakeExec();
    const result = await approveMerge(inbox, request.id, {
      exec,
      gate: goodGate,
      now: new Date(NOW.getTime() + MERGE_REQUEST_TTL_MS),
    });
    expect(result.merged).toBe(false);
    expect(result.reason).toMatch(/expired/);
    expect(calls).toHaveLength(0);
    expect((await inbox.store.getRequest(request.id))?.status).toBe("expired");
  });
});

describe("merge approval", () => {
  it("merges with the exact gh arguments and revokes the one-use grant", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec, calls } = fakeExec();
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.merged).toBe(true);
    expect(result.reason).toMatch(/merged pull request 7/);
    expect(mergeCall(calls)?.args).toEqual([
      "pr",
      "merge",
      "7",
      "--repo",
      "guglxni/lucubra",
      "--merge",
      "--match-head-commit",
      HEAD,
    ]);
    const grants = await inbox.store.listGrants();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ status: "revoked", argumentScope: "exact", duration: "per-call", arguments: INPUT });
  });

  it("does not approve a request that does not exist", async () => {
    const { inbox } = newInbox();
    const { exec, calls } = fakeExec();
    const result = await approveMerge(inbox, "missing", { exec, gate: goodGate, now: NOW });
    expect(result.merged).toBe(false);
    expect(result.reason).toMatch(/does not exist/);
    expect(calls).toHaveLength(0);
  });

  it("refuses a pull request that is not open", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({ pull: pullRequest({ state: "closed" }) });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result).toMatchObject({ merged: false });
    expect(result.reason).toMatch(/not open/);
  });

  it("refuses a draft pull request", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({ pull: pullRequest({ draft: true }) });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.reason).toMatch(/draft/);
  });

  it("refuses a pull request whose base is not main", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({ pull: pullRequest({ base: { ref: "release" } }) });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.reason).toMatch(/not main/);
  });

  it("refuses a pull request whose head is not the approved commit", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({ pull: pullRequest({ head: { sha: OTHER_HEAD, repo: { name: "lucubra", owner: { login: "guglxni" } } } }) });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.reason).toMatch(/not approved/);
  });

  it("refuses a pull request whose head repository is different", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({
      pull: pullRequest({ head: { sha: HEAD, repo: { name: "lucubra", owner: { login: "someone-else" } } } }),
    });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.reason).toMatch(/head repository/);
  });

  it("refuses a SonarQube gate that is not OK", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec();
    const result = await approveMerge(inbox, request.id, {
      exec,
      gate: async () => ({ status: "ERROR", headSha: HEAD }),
      now: NOW,
    });
    expect(result.reason).toMatch(/not OK/);
  });

  it("refuses a SonarQube gate that cannot be tied to a commit", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec();
    const result = await approveMerge(inbox, request.id, {
      exec,
      gate: async () => ({ status: "OK" }),
      now: NOW,
    });
    expect(result.reason).toMatch(/cannot be tied to a commit/);
  });

  it("refuses a SonarQube gate for another commit", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec();
    const result = await approveMerge(inbox, request.id, {
      exec,
      gate: async () => ({ status: "OK", headSha: OTHER_HEAD }),
      now: NOW,
    });
    expect(result.reason).toMatch(/not approved head/);
  });

  it("approves twice but merges once", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec, calls } = fakeExec();
    const first = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    const second = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(first.merged).toBe(true);
    expect(second).toMatchObject({ merged: false });
    expect(second.reason).toMatch(/not pending/);
    expect(calls.filter((call) => call.args[0] === "pr" && call.args[1] === "merge")).toHaveLength(1);
  });

  it("revokes the grant when the merge fails", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const { exec } = fakeExec({ merge: { code: 1, stdout: "", stderr: "merge refused" } });
    const result = await approveMerge(inbox, request.id, { exec, gate: goodGate, now: NOW });
    expect(result.merged).toBe(false);
    expect(result.reason).toMatch(/merge refused/);
    const grants = await inbox.store.listGrants();
    expect(grants).toHaveLength(1);
    expect(grants[0]?.status).toBe("revoked");
  });

  it("lets a person try again after a failed merge", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const failing = fakeExec({ merge: { code: 1, stdout: "", stderr: "merge refused" } });
    await approveMerge(inbox, request.id, { exec: failing.exec, gate: goodGate, now: NOW });
    expect((await listInbox(inbox))[0]?.status).toBe("pending");
    const working = fakeExec();
    expect((await approveMerge(inbox, request.id, { exec: working.exec, gate: goodGate, now: NOW })).merged).toBe(true);
  });

  it("rejects a pending request with the given reason", async () => {
    const { inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const rejected = await rejectMerge(inbox, request.id, "not this week");
    expect(rejected).toMatchObject({ status: "rejected", decisionReason: "not this week" });
  });
});

describe("SonarQube pull request gate", () => {
  it("uses the project pull request list to read status and commit", async () => {
    const url = pullRequestListUrl("project-key");
    expect(url).toBe("https://sonarcloud.io/api/project_pull_requests/list?project=project-key");
    const gate = await readSonarPullRequestGate({
      projectKey: "project-key",
      pullRequest: 7,
      fetchText: async (url) => {
        if (url.includes("qualitygates/project_status")) {
          return JSON.stringify({ projectStatus: { status: "OK" } });
        }
        return JSON.stringify({
          pullRequests: [
            {
              key: "7",
              status: { qualityGateStatus: "OK" },
              commit: { sha: HEAD },
            },
          ],
        });
      },
    });
    expect(gate).toEqual({ status: "OK", headSha: HEAD });
  });

  it("reports no commit when SonarQube does not provide one", async () => {
    const gate = await readSonarPullRequestGate({
      projectKey: "project-key",
      pullRequest: 7,
      fetchText: async (url) => {
        if (url.includes("qualitygates/project_status")) {
          return JSON.stringify({ projectStatus: { status: "OK" } });
        }
        return JSON.stringify({ pullRequests: [{ key: "7", status: { qualityGateStatus: "OK" } }] });
      },
    });
    expect(gate).toEqual({ status: "OK" });
  });
});

describe("approvals command", () => {
  it("lists queued requests", async () => {
    const { root, inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const term = terminal();
    const code = await approvalsCommand(["list", "--root", root], { stdout: term.stdout, now: NOW });
    expect(code).toBe(0);
    expect(term.out()).toContain(request.id);
    expect(term.out()).toContain("pending");
  });

  it("refuses to approve without a TTY", async () => {
    const { root, inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const input = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let err = "";
    stderr.on("data", (chunk: Buffer) => { err += chunk.toString("utf8"); });
    const { exec, calls } = fakeExec();
    const code = await approvalsCommand(["approve", request.id, "--root", root], {
      stdin: input,
      isTTY: false,
      stdout,
      stderr,
      exec,
      gate: goodGate,
      now: NOW,
    });
    expect(code).toBe(1);
    expect(err).toMatch(/interactive terminal/);
    expect(calls).toHaveLength(0);
    expect((await inbox.store.getRequest(request.id))?.status).toBe("pending");
  });

  it("does not approve when the typed pull request number is wrong", async () => {
    const { root, inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const term = terminal();
    const { exec, calls } = fakeExec();
    const running = approvalsCommand(["approve", request.id, "--root", root], {
      stdin: term.input,
      isTTY: true,
      stdout: term.stdout,
      stderr: term.stderr,
      exec,
      gate: goodGate,
      now: NOW,
    });
    setImmediate(() => term.input.write("8\n"));
    const code = await running;
    expect(code).toBe(1);
    expect(term.err()).toMatch(/did not match/);
    expect(calls).toHaveLength(0);
    expect((await inbox.store.getRequest(request.id))?.status).toBe("pending");
  });

  it("approves at a terminal after the exact pull request number is typed", async () => {
    const { root, inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const term = terminal();
    const { exec, calls } = fakeExec();
    const running = approvalsCommand(["approve", request.id, "--root", root], {
      stdin: term.input,
      isTTY: true,
      stdout: term.stdout,
      stderr: term.stderr,
      exec,
      gate: goodGate,
      now: NOW,
    });
    setImmediate(() => term.input.write("7\n"));
    const code = await running;
    expect(code).toBe(0);
    expect(term.out()).toContain("pull request: guglxni/lucubra#7");
    expect(term.out()).toContain(HEAD);
    expect(term.out()).toContain("lodash@4.17.21");
    expect(term.out()).toContain("gate: OK");
    expect(mergeCall(calls)?.args).toContain("--match-head-commit");
    expect((await inbox.store.getRequest(request.id))?.status).toBe("approved");
  });

  it("requires a reason to reject", async () => {
    const { root, inbox } = newInbox();
    const request = await queueMerge(inbox, INPUT, NOW);
    const stderr = new PassThrough();
    const code = await approvalsCommand(["reject", request.id, "--root", root], { stderr });
    expect(code).toBe(2);
  });
});