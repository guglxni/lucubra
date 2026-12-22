/**
 * Append-only evidence log on disk:
 *   <root>/evidence/leaves/NNNNNN.dsse.json   one DSSE envelope per leaf
 *   <root>/evidence/sth/NNNNNN.json           signed tree heads, in order
 * The leaf data is the canonical envelope bytes. Appending an envelope whose
 * leaf hash is already present is a no-op, so a retried step cannot add a
 * duplicate leaf.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KeyObject } from "node:crypto";
import { Envelope, envelopeBytes } from "./dsse.ts";
import { hashLeaf, inclusionProof, rootFromLeafHashes, toHex, type Hash } from "./merkle.ts";
import { SignedTreeHead, signTreeHead } from "./sth.ts";
import { byCodeUnit } from "../util/order.ts";

const pad = (n: number) => String(n).padStart(6, "0");

export interface LeafRecord {
  index: number;
  file: string;
  envelope: Envelope;
  leafHash: Hash;
}

export class EvidenceLog {
  readonly leavesDir: string;
  readonly sthDir: string;

  constructor(root: string) {
    this.leavesDir = join(root, "evidence", "leaves");
    this.sthDir = join(root, "evidence", "sth");
  }

  init(): this {
    mkdirSync(this.leavesDir, { recursive: true });
    mkdirSync(this.sthDir, { recursive: true });
    return this;
  }

  private files(dir: string, suffix: string): string[] {
    if (!existsSync(dir)) return [];
    const names = readdirSync(dir).filter((f) => f.endsWith(suffix)).sort(byCodeUnit);
    names.forEach((f, i) => {
      if (f !== `${pad(i)}${suffix}`) throw new Error(`log gap or stray file in ${dir}: expected ${pad(i)}${suffix}, found ${f}`);
    });
    return names;
  }

  leaves(): LeafRecord[] {
    return this.files(this.leavesDir, ".dsse.json").map((file, index) => {
      const raw = JSON.parse(readFileSync(join(this.leavesDir, file), "utf8"));
      const envelope = Envelope.parse(raw);
      return { index, file, envelope, leafHash: hashLeaf(envelopeBytes(envelope)) };
    });
  }

  treeHeads(): SignedTreeHead[] {
    return this.files(this.sthDir, ".json").map((f) => SignedTreeHead.parse(JSON.parse(readFileSync(join(this.sthDir, f), "utf8"))));
  }

  append(envelope: Envelope): { index: number; leafHash: string; appended: boolean } {
    this.init();
    const env = Envelope.parse(envelope);
    const leafHash = hashLeaf(envelopeBytes(env));
    const existing = this.leaves();
    const hit = existing.find((l) => toHex(l.leafHash) === toHex(leafHash));
    if (hit) return { index: hit.index, leafHash: toHex(leafHash), appended: false };
    const index = existing.length;
    writeFileSync(join(this.leavesDir, `${pad(index)}.dsse.json`), JSON.stringify(env, null, 2) + "\n", { flag: "wx" });
    return { index, leafHash: toHex(leafHash), appended: true };
  }

  writeTreeHead(privateKey: KeyObject, now: Date = new Date()): SignedTreeHead {
    this.init();
    const hashes = this.leaves().map((l) => l.leafHash);
    const sth = signTreeHead({ size: hashes.length, rootHash: toHex(rootFromLeafHashes(hashes)), timestamp: now.toISOString() }, privateKey);
    const seq = this.treeHeads().length;
    writeFileSync(join(this.sthDir, `${pad(seq)}.json`), JSON.stringify(sth, null, 2) + "\n", { flag: "wx" });
    return sth;
  }

  proveInclusion(index: number, treeSize?: number): string[] {
    const hashes = this.leaves().map((l) => l.leafHash);
    return inclusionProof(index, hashes.slice(0, treeSize ?? hashes.length)).map(toHex);
  }
}
