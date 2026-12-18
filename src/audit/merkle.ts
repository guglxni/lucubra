/**
 * RFC 9162 (Certificate Transparency 2.0) Merkle tree, section 2.1.
 *
 * Leaf hash:  H(0x00 || data)
 * Node hash:  H(0x01 || left || right)
 * Empty tree: H("")
 * H is SHA-256. Trees split at k, the largest power of two smaller than n.
 *
 * Functions take leaf hashes, so callers hash each envelope once with hashLeaf
 * and keep the hashes. See docs/math/05-merkle-log.md.
 */
import { createHash } from "node:crypto";

export type Hash = Uint8Array;

const LEAF_PREFIX = Uint8Array.of(0x00);
const NODE_PREFIX = Uint8Array.of(0x01);

function sha256(...parts: Uint8Array[]): Hash {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
}

export function hashLeaf(data: Uint8Array): Hash {
  return sha256(LEAF_PREFIX, data);
}

export function hashChildren(left: Hash, right: Hash): Hash {
  return sha256(NODE_PREFIX, left, right);
}

export function emptyRoot(): Hash {
  return sha256();
}

export function equalHash(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function toHex(h: Uint8Array): string {
  return Buffer.from(h).toString("hex");
}

export function fromHex(s: string): Hash {
  if (!/^([a-f0-9]{2})*$/i.test(s)) throw new Error(`not hex: ${s}`);
  return new Uint8Array(Buffer.from(s, "hex"));
}

/** Largest power of two strictly smaller than n (n >= 2). */
export function splitPoint(n: number): number {
  if (!Number.isSafeInteger(n) || n < 2) throw new Error(`splitPoint needs n >= 2, got ${n}`);
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/** MTH(D[n]) over leaf hashes. */
export function rootFromLeafHashes(leafHashes: readonly Hash[]): Hash {
  const n = leafHashes.length;
  if (n === 0) return emptyRoot();
  if (n === 1) return leafHashes[0]!;
  const k = splitPoint(n);
  return hashChildren(rootFromLeafHashes(leafHashes.slice(0, k)), rootFromLeafHashes(leafHashes.slice(k)));
}

/** PATH(m, D[n]): audit path for leaf index m (0-based). */
export function inclusionProof(index: number, leafHashes: readonly Hash[]): Hash[] {
  const n = leafHashes.length;
  if (!Number.isSafeInteger(index) || index < 0 || index >= n) {
    throw new Error(`leaf index ${index} out of range for tree size ${n}`);
  }
  return path(index, leafHashes);
}

function path(m: number, d: readonly Hash[]): Hash[] {
  const n = d.length;
  if (n === 1) return [];
  const k = splitPoint(n);
  if (m < k) return [...path(m, d.slice(0, k)), rootFromLeafHashes(d.slice(k))];
  return [...path(m - k, d.slice(k)), rootFromLeafHashes(d.slice(0, k))];
}

/** PROOF(m, D[n]): consistency proof from size m to the full tree. */
export function consistencyProof(size1: number, leafHashes: readonly Hash[]): Hash[] {
  const n = leafHashes.length;
  if (!Number.isSafeInteger(size1) || size1 < 0 || size1 > n) {
    throw new Error(`size ${size1} out of range for tree size ${n}`);
  }
  if (size1 === 0 || size1 === n) return [];
  return subproof(size1, leafHashes, true);
}

function subproof(m: number, d: readonly Hash[], b: boolean): Hash[] {
  const n = d.length;
  if (m === n) return b ? [] : [rootFromLeafHashes(d)];
  const k = splitPoint(n);
  if (m <= k) return [...subproof(m, d.slice(0, k), b), rootFromLeafHashes(d.slice(k))];
  return [...subproof(m - k, d.slice(k), false), rootFromLeafHashes(d.slice(0, k))];
}

/**
 * RFC 9162 section 2.1.3.2. Returns true when leafHash at index is in the tree
 * of the given size and root.
 */
export function verifyInclusion(
  index: number,
  treeSize: number,
  leafHash: Hash,
  proof: readonly Hash[],
  root: Hash,
): boolean {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(treeSize)) return false;
  if (index < 0 || index >= treeSize) return false;
  let fn = index;
  let sn = treeSize - 1;
  let r = leafHash;
  for (const p of proof) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = hashChildren(p, r);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = hashChildren(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equalHash(r, root);
}

/**
 * RFC 9162 section 2.1.4.2. Returns true when the tree of size2 and root2
 * extends the tree of size1 and root1.
 */
export function verifyConsistency(
  size1: number,
  size2: number,
  root1: Hash,
  root2: Hash,
  proof: readonly Hash[],
): boolean {
  if (!Number.isSafeInteger(size1) || !Number.isSafeInteger(size2)) return false;
  if (size1 < 0 || size2 < size1) return false;
  if (size1 === size2) return proof.length === 0 && equalHash(root1, root2);
  if (size1 === 0) return proof.length === 0;
  if (proof.length === 0) return false;

  const c = isPowerOfTwo(size1) ? [root1, ...proof] : [...proof];
  let fn = size1 - 1;
  let sn = size2 - 1;
  while (fn % 2 === 1) {
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  let fr = c[0]!;
  let sr = c[0]!;
  for (const p of c.slice(1)) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      fr = hashChildren(p, fr);
      sr = hashChildren(p, sr);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      sr = hashChildren(sr, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equalHash(fr, root1) && equalHash(sr, root2);
}
