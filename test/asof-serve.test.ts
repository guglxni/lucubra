import { spawnSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { asofCommand } from "../src/cli/commands.ts";
import { EvidenceLog } from "../src/audit/log.ts";
import { buildStatement, signStatement, statementId } from "../src/audit/statement.ts";
import { createSerialQueue } from "../src/trigger/queue.ts";
import { COMMIT, COMMIT2, REPO } from "./helpers/audit.ts";

const BIN = fileURLToPath(new URL("../bin/lucubra.ts", import.meta.url));
const FINDING = "GHSA-asof-serve-1";
const EARLY = "2026-12-20T02:11:00Z";
const LATE = "2026-12-21T02:11:00Z";
const OLD_STATEMENT = statementId(FINDING, COMMIT);
const NEW_STATEMENT = statementId(FINDING, COMMIT2);

function tempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "lc-asof-serve-")));
}

function trustKey(root: string, publicKey: KeyObject): void {
  mkdirSync(join(root, "keys"), { recursive: true });
  writeFileSync(join(root, "keys", "lucubra.pub"), publicKey.export({ type: "spki", format: "pem" }));
}

function oracleAt(observedAt: string, verdict: "reachable" | "not_reachable") {
  return {
    oracle: "jelly" as const,
    kind: "static_analysis" as const,
    verdict,
    evidenceRef: "sha256:" + "c".repeat(64),
    observedAt,
  };
}

function appendFlip(root: string, privateKey: KeyObject): void {
  const log = new EvidenceLog(root).init();
  log.append(
    signStatement(
      buildStatement(REPO, COMMIT, {
        kind: "assessment",
        statementId: OLD_STATEMENT,
        finding: { source: "osv", id: FINDING },
        decision: "not_affected",
        justification: "vulnerable_code_not_in_execute_path",
        impactStatement: "no call path reaches the vulnerable function",
        oracles: [oracleAt(EARLY, "not_reachable")],
      }),
      privateKey,
    ),
  );
  log.append(
    signStatement(
      buildStatement(REPO, COMMIT2, {
        kind: "assessment",
        statementId: NEW_STATEMENT,
        finding: { source: "osv", id: FINDING },
        decision: "affected",
        reason: "the target now calls the vulnerable function",
        oracles: [oracleAt(LATE, "reachable")],
      }),
      privateKey,
    ),
  );
  log.writeTreeHead(privateKey, new Date(LATE));
}

async function runAsof(root: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    out.push(parts.map(String).join(" "));
  });
  const error = vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    err.push(parts.map(String).join(" "));
  });
  try {
    const code = await asofCommand(["--root", root, ...args]);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
}

describe("asof", () => {
  it("returns the old and new answers across a flip and lists both in history", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const root = tempRoot();
    trustKey(root, publicKey);
    appendFlip(root, privateKey);

    const earlier = await runAsof(root, ["--id", FINDING, "--at", "2026-12-20T12:00:00Z"]);
    expect(earlier.code).toBe(0);
    expect(JSON.parse(earlier.stdout)).toMatchObject({ statementId: OLD_STATEMENT, decision: "not_affected", validFrom: EARLY });

    const later = await runAsof(root, ["--id", FINDING, "--at", "2026-12-21T12:00:00Z"]);
    expect(later.code).toBe(0);
    expect(JSON.parse(later.stdout)).toMatchObject({ statementId: NEW_STATEMENT, decision: "affected", validFrom: LATE });

    const history = await runAsof(root, ["--id", FINDING, "--history"]);
    expect(history.code).toBe(0);
    expect((JSON.parse(history.stdout) as { decision: string }[]).map((b) => b.decision)).toEqual(["not_affected", "affected"]);
  });

  it("handles an unknown advisory and a bad --at", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const root = tempRoot();
    trustKey(root, publicKey);
    appendFlip(root, privateKey);

    const unknown = await runAsof(root, ["--id", "GHSA-unknown", "--history"]);
    expect(unknown.code).toBe(0);
    expect(unknown.stdout).toBe("no beliefs for GHSA-unknown");

    const bad = await runAsof(root, ["--id", FINDING, "--at", "not-a-time"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--at is not a valid ISO time: not-a-time");
  });

  it("ignores a log signed by a key other than keys/lucubra.pub", async () => {
    const signer = generateKeyPairSync("ed25519");
    const trusted = generateKeyPairSync("ed25519");
    const root = tempRoot();
    trustKey(root, trusted.publicKey);
    appendFlip(root, signer.privateKey);

    const result = await runAsof(root, ["--id", FINDING, "--at", "2026-12-21T12:00:00Z"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`no belief for ${FINDING} at 2026-12-21T12:00:00Z`);
  });
});

describe("serve", () => {
  it("refuses to start without LUCUBRA_WEBHOOK_SECRET", () => {
    const env = { ...process.env };
    delete env["LUCUBRA_WEBHOOK_SECRET"];
    const result = spawnSync(process.execPath, [BIN, "serve"], { encoding: "utf8", env, timeout: 10_000 });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("LUCUBRA_WEBHOOK_SECRET is not set; refusing to start the webhook listener");
  }, 60_000);

  it("refuses a bad port", () => {
    const result = spawnSync(process.execPath, [BIN, "serve", "--port", "not-a-port"], {
      encoding: "utf8",
      env: { ...process.env, LUCUBRA_WEBHOOK_SECRET: "test-secret" },
      timeout: 10_000,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--port must be an integer from 0 to 65535");
  }, 60_000);
});

describe("serial queue", () => {
  it("runs exactly once more when three triggers arrive during a run", async () => {
    const runs: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const trigger = createSerialQueue(async (n: number) => {
      runs.push(n);
      if (n === 1) await gate;
    });

    const first = trigger(1);
    expect(runs).toEqual([1]);
    const duringRun = [trigger(2), trigger(3), trigger(4)];
    release();
    await Promise.all([first, ...duringRun]);

    expect(runs).toEqual([1, 2]);
  });

  it("still runs the queued trigger when the run in flight fails", async () => {
    const runs: number[] = [];
    const trigger = createSerialQueue(async (n: number) => {
      runs.push(n);
      await new Promise((resolve) => setImmediate(resolve));
      if (n === 1) throw new Error("run failed");
    });
    const first = trigger(1);
    await trigger(2);
    await expect(first).rejects.toThrow("run failed");
    expect(runs).toEqual([1, 2]);
  });

  it("does not let a failing run block the next one", async () => {
    const runs: number[] = [];
    const trigger = createSerialQueue(async (n: number) => {
      runs.push(n);
      if (n === 1) throw new Error("run failed");
    });

    await expect(trigger(1)).rejects.toThrow("run failed");
    await trigger(2);
    expect(runs).toEqual([1, 2]);
  });
});