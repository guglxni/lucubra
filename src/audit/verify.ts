/**
 * lucubra verify: the checks listed in docs/math/05-merkle-log.md.
 */
import { execFileSync } from "node:child_process";
import type { KeyObject } from "node:crypto";
import { verifyEnvelope } from "./dsse.ts";
import { EvidenceLog } from "./log.ts";
import { consistencyProof, fromHex, inclusionProof, rootFromLeafHashes, toHex, verifyConsistency, verifyInclusion } from "./merkle.ts";
import { Statement } from "./statement.ts";
import { verifyTreeHead } from "./sth.ts";
import { systemBin } from "../util/bin.ts";

export interface VerifyOptions {
  /** Git checkout of the target repo; enables the fixed-commit ancestry check. */
  repoDir?: string;
  mainRef?: string;
  /** Explicit git binary; defaults to the first system git. */
  gitBin?: string;
}

export interface VerifyReport {
  ok: boolean;
  leaves: number;
  treeHeads: number;
  failures: string[];
  warnings: string[];
}

export function verifyLog(root: string, trusted: readonly KeyObject[], opts: VerifyOptions = {}): VerifyReport {
  const failures: string[] = [];
  const warnings: string[] = [];
  const log = new EvidenceLog(root);

  let leaves;
  let heads;
  try {
    leaves = log.leaves();
    heads = log.treeHeads();
  } catch (e) {
    return { ok: false, leaves: 0, treeHeads: 0, failures: [`cannot read log: ${(e as Error).message}`], warnings };
  }

  // 1. Envelope signatures and statement schema.
  const statements = new Map<number, Statement>();
  for (const leaf of leaves) {
    const r = verifyEnvelope(leaf.envelope, trusted);
    if (!r.ok) {
      failures.push(`leaf ${leaf.file}: ${r.reason}`);
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(r.payload.toString("utf8"));
    } catch {
      failures.push(`leaf ${leaf.file}: payload is not JSON`);
      continue;
    }
    const s = Statement.safeParse(json);
    if (!s.success) failures.push(`leaf ${leaf.file}: statement fails schema: ${s.error.issues[0]?.message}`);
    else statements.set(leaf.index, s.data);
  }

  const hashes = leaves.map((l) => l.leafHash);

  // 2 and 3. Tree heads: signature, root over the first `size` leaves, consistency between consecutive heads.
  if (heads.length === 0) failures.push("no signed tree head");
  heads.forEach((h, i) => {
    const name = `sth ${String(i).padStart(6, "0")}`;
    if (!verifyTreeHead(h, trusted)) failures.push(`${name}: signature does not verify`);
    if (h.size > hashes.length) {
      failures.push(`${name}: covers ${h.size} leaves but the log holds ${hashes.length} (log truncated)`);
      return;
    }
    if (toHex(rootFromLeafHashes(hashes.slice(0, h.size))) !== h.rootHash) failures.push(`${name}: root does not match the leaves`);
    const prev = heads[i - 1];
    if (prev) {
      if (h.size < prev.size) failures.push(`${name}: size went down from ${prev.size} to ${h.size}`);
      else if (prev.size <= hashes.length) {
        const proof = consistencyProof(prev.size, hashes.slice(0, h.size));
        if (!verifyConsistency(prev.size, h.size, fromHex(prev.rootHash), fromHex(h.rootHash), proof)) {
          failures.push(`${name}: not consistent with the previous tree head`);
        }
      }
      if (Date.parse(h.timestamp) < Date.parse(prev.timestamp)) failures.push(`${name}: timestamp goes backwards`);
    }
  });

  // 4. Inclusion of every covered leaf under the latest head.
  const latest = heads.at(-1);
  if (latest && latest.size <= hashes.length) {
    for (let i = 0; i < latest.size; i++) {
      const proof = inclusionProof(i, hashes.slice(0, latest.size));
      if (!verifyInclusion(i, latest.size, hashes[i]!, proof, fromHex(latest.rootHash))) failures.push(`leaf ${i}: inclusion proof fails`);
    }
    if (hashes.length > latest.size) warnings.push(`${hashes.length - latest.size} leaf or leaves not yet covered by a signed tree head`);
  }

  // 5. Fixed statements point at commits that are on main.
  const byId = new Map<string, Statement>();
  for (const s of statements.values()) byId.set(s.predicate.statementId, s);
  for (const [index, s] of statements) {
    if (s.predicate.decision !== "fixed" && s.predicate.decision !== "merged") continue;
    const digest = s.subject[0]?.digest;
    if (!digest || !("gitCommit" in digest)) {
      failures.push(`leaf ${index}: fixed statement has no commit subject`);
      continue;
    }
    if (!opts.repoDir) {
      warnings.push(`leaf ${index}: ancestry of ${digest.gitCommit.slice(0, 7)} not checked (no --repo)`);
      continue;
    }
    try {
      execFileSync(opts.gitBin ?? systemBin("git"), ["-C", opts.repoDir, "merge-base", "--is-ancestor", digest.gitCommit, opts.mainRef ?? "main"], { stdio: "ignore" });
    } catch {
      failures.push(`leaf ${index}: commit ${digest.gitCommit.slice(0, 7)} is not an ancestor of ${opts.mainRef ?? "main"}`);
    }
  }

  // 6. Every superseded statement has a withdrawal leaf.
  const withdrawn = new Set<string>();
  for (const s of statements.values()) {
    if (s.predicate.kind === "withdrawal" && s.predicate.supersedes) withdrawn.add(s.predicate.supersedes);
  }
  for (const [index, s] of statements) {
    const old = s.predicate.supersedes;
    if (!old || s.predicate.kind === "withdrawal") continue;
    if (!withdrawn.has(old)) failures.push(`leaf ${index}: supersedes ${old} but no withdrawal leaf names it`);
    if (!byId.has(old)) warnings.push(`leaf ${index}: supersedes ${old}, which is not in this log`);
  }

  return { ok: failures.length === 0, leaves: leaves.length, treeHeads: heads.length, failures, warnings };
}
