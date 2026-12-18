import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPrivateKey, loadPublicKey } from "../../src/audit/dsse.ts";
import { buildStatement, signStatement, statementId } from "../../src/audit/statement.ts";
import { TEST_ONLY_PRIVATE_KEY_PEM, TEST_ONLY_PUBLIC_KEY_PEM } from "../vectors/test-only-ed25519.ts";

export const priv = loadPrivateKey(TEST_ONLY_PRIVATE_KEY_PEM);
export const pub = loadPublicKey(TEST_ONLY_PUBLIC_KEY_PEM);
export const REPO = "https://github.com/guglxni/lucubra-target";
export const COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
export const COMMIT2 = "b2c3d4e5f60718293a4b5c6d7e8f901234567890";

export function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), "lucubra-log-"));
}

const oracles = [
  { oracle: "jelly", kind: "static_analysis", verdict: "not_reachable", evidenceRef: "sha256:" + "a".repeat(64), observedAt: "2026-12-21T02:10:00Z" },
  { oracle: "probe", kind: "execution", verdict: "not_reachable", evidenceRef: "probes/GHSA-35jh-r3h4-6jhm", observedAt: "2026-12-21T02:11:00Z" },
] as const;

export function notAffected(findingId: string, commit = COMMIT) {
  return signStatement(
    buildStatement(REPO, commit, {
      kind: "assessment",
      statementId: statementId(findingId, commit),
      finding: { source: "osv", id: findingId },
      decision: "not_affected",
      justification: "vulnerable_code_not_in_execute_path",
      oracles: [...oracles],
    }),
    priv,
  );
}

export function fixed(findingId: string, commit = COMMIT2, supersedes?: string) {
  return signStatement(
    buildStatement(REPO, commit, {
      kind: "fix",
      statementId: statementId(findingId, commit),
      finding: { source: "osv", id: findingId },
      decision: "fixed",
      pullRequest: 7,
      ...(supersedes ? { supersedes } : {}),
    }),
    priv,
  );
}

export function withdrawal(oldId: string, newId: string, commit = COMMIT2) {
  return signStatement(
    buildStatement(REPO, commit, {
      kind: "withdrawal",
      statementId: newId,
      finding: { source: "osv", id: oldId.split(":")[1]! },
      decision: "withdrawn",
      supersedes: oldId,
      replacedBy: newId,
      reason: "the target started calling template()",
    }),
    priv,
  );
}
