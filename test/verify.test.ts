import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EvidenceLog } from "../src/audit/log.ts";
import { statementId } from "../src/audit/statement.ts";
import { verifyLog } from "../src/audit/verify.ts";
import { TEST_ONLY_PUBLIC_KEY_PEM } from "./vectors/test-only-ed25519.ts";
import { COMMIT, COMMIT2, fixed, notAffected, priv, pub, tempRoot, withdrawal } from "./helpers/audit.ts";

const t1 = new Date("2026-12-20T01:00:00Z");
const t2 = new Date("2026-12-21T01:00:00Z");

/** Two nights: three statements, then a fix that supersedes one of them. */
function twoNights() {
  const root = tempRoot();
  const log = new EvidenceLog(root).init();
  log.append(notAffected("GHSA-35jh-r3h4-6jhm"));
  log.append(notAffected("GHSA-r5fr-rjxr-66jc"));
  log.append(notAffected("GHSA-dev-only"));
  log.writeTreeHead(priv, t1);
  const old = statementId("GHSA-35jh-r3h4-6jhm", COMMIT);
  const neu = statementId("GHSA-35jh-r3h4-6jhm", COMMIT2);
  log.append(withdrawal(old, neu));
  log.append(fixed("GHSA-35jh-r3h4-6jhm", COMMIT2, old));
  log.writeTreeHead(priv, t2);
  return { root, log };
}

describe("evidence log", () => {
  it("does not append the same envelope twice", () => {
    const log = new EvidenceLog(tempRoot()).init();
    const env = notAffected("GHSA-35jh-r3h4-6jhm");
    expect(log.append(env).appended).toBe(true);
    const again = log.append(env);
    expect(again.appended).toBe(false);
    expect(again.index).toBe(0);
    expect(log.leaves()).toHaveLength(1);
  });
});

describe("verifyLog", () => {
  it("passes an untouched two-night log, with consistency between the heads", () => {
    const { root } = twoNights();
    const r = verifyLog(root, [pub]);
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.leaves).toBe(5);
    expect(r.treeHeads).toBe(2);
  });

  it("fails when a leaf is tampered with", () => {
    const { root, log } = twoNights();
    const file = join(log.leavesDir, "000001.dsse.json");
    const env = JSON.parse(readFileSync(file, "utf8"));
    const body = JSON.parse(Buffer.from(env.payload, "base64").toString("utf8"));
    body.predicate.justification = "component_not_present";
    env.payload = Buffer.from(JSON.stringify(body)).toString("base64");
    writeFileSync(file, JSON.stringify(env));
    const r = verifyLog(root, [pub]);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/000001.*no trusted signature/);
  });

  it("fails when a re-signed leaf changes history under an old tree head", () => {
    const { root, log } = twoNights();
    writeFileSync(join(log.leavesDir, "000002.dsse.json"), JSON.stringify(notAffected("GHSA-swapped")));
    const r = verifyLog(root, [pub]);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/root does not match/);
  });

  it("fails when the log is truncated", () => {
    const { root, log } = twoNights();
    rmSync(join(log.leavesDir, "000004.dsse.json"));
    const r = verifyLog(root, [pub]);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/truncated/);
  });

  it("fails when a statement supersedes another without a withdrawal leaf", () => {
    const root = tempRoot();
    const log = new EvidenceLog(root).init();
    log.append(notAffected("GHSA-35jh-r3h4-6jhm"));
    log.append(fixed("GHSA-35jh-r3h4-6jhm", COMMIT2, statementId("GHSA-35jh-r3h4-6jhm", COMMIT)));
    log.writeTreeHead(priv, t1);
    const r = verifyLog(root, [pub]);
    expect(r.ok).toBe(false);
    expect(r.failures.join("\n")).toMatch(/no withdrawal leaf/);
  });

  it("fails with no tree head and warns about uncovered leaves", () => {
    const root = tempRoot();
    const log = new EvidenceLog(root).init();
    log.append(notAffected("GHSA-x"));
    expect(verifyLog(root, [pub]).failures).toContain("no signed tree head");
    log.writeTreeHead(priv, t1);
    log.append(notAffected("GHSA-y"));
    const r = verifyLog(root, [pub]);
    expect(r.ok).toBe(true);
    expect(r.warnings.join("\n")).toMatch(/not yet covered/);
  });

  it("checks that fixed commits are ancestors of main when given a repo", () => {
    const repo = tempRoot();
    const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "one");
    const onMain = git("rev-parse", "HEAD");
    const root = tempRoot();
    const log = new EvidenceLog(root).init();
    log.append(fixed("GHSA-a", onMain));
    log.append(fixed("GHSA-b", "c".repeat(40)));
    log.writeTreeHead(priv, t1);
    const r = verifyLog(root, [pub], { repoDir: repo });
    expect(r.failures).toHaveLength(1);
    expect(r.failures[0]).toMatch(/leaf 1: commit cccccc/);
  });
});

describe("lucubra verify CLI", () => {
  it("exits 0 on a good log and 1 on a tampered one", () => {
    const { root, log } = twoNights();
    mkdirSync(join(root, "keys"), { recursive: true });
    const key = join(root, "keys", "lucubra.pub");
    writeFileSync(key, TEST_ONLY_PUBLIC_KEY_PEM);
    const run = () => spawnSync(process.execPath, ["bin/lucubra.ts", "verify", "--dir", root, "--key", key], { encoding: "utf8" });
    const good = run();
    expect(good.stdout).toMatch(/^PASS: 5 leaves, 2 tree heads/);
    expect(good.status).toBe(0);
    rmSync(join(log.leavesDir, "000004.dsse.json"));
    const bad = run();
    expect(bad.status).toBe(1);
    expect(bad.stdout).toMatch(/FAIL/);
  }, 30_000);
});
