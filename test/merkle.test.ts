import { describe, expect, it } from "vitest";
import {
  consistencyProof,
  emptyRoot,
  fromHex,
  hashLeaf,
  inclusionProof,
  rootFromLeafHashes,
  splitPoint,
  toHex,
  verifyConsistency,
  verifyInclusion,
} from "../src/audit/merkle.ts";
import * as v from "./vectors/rfc9162.ts";

const leaves = v.leafInputs.map((x) => hashLeaf(fromHex(x)));
const hexes = (hs: Uint8Array[]) => hs.map(toHex);

describe("RFC 9162 hashing", () => {
  it("hashes leaves with the 0x00 prefix", () => {
    expect(hexes(leaves)).toEqual(v.leafHashes);
  });

  it("empty tree root is SHA-256 of nothing", () => {
    expect(toHex(emptyRoot())).toBe(v.rootHashes[0]);
  });

  it("matches the root of every tree size 0 to 8", () => {
    for (let n = 0; n <= 8; n++) {
      expect(toHex(rootFromLeafHashes(leaves.slice(0, n))), `size ${n}`).toBe(v.rootHashes[n]);
    }
  });

  it("splits at the largest power of two below n", () => {
    expect([2, 3, 4, 5, 7, 8, 9].map(splitPoint)).toEqual([1, 2, 2, 4, 4, 4, 8]);
    expect(() => splitPoint(1)).toThrow();
  });
});

describe("inclusion proofs", () => {
  it("generates the published audit paths", () => {
    for (const p of v.inclusionProofs) {
      expect(hexes(inclusionProof(p.leaf - 1, leaves.slice(0, p.size))), `leaf ${p.leaf} size ${p.size}`).toEqual(p.proof);
    }
  });

  it("verifies the published audit paths", () => {
    for (const p of v.inclusionProofs) {
      const ok = verifyInclusion(p.leaf - 1, p.size, leaves[p.leaf - 1]!, p.proof.map(fromHex), fromHex(v.rootHashes[p.size]!));
      expect(ok, `leaf ${p.leaf} size ${p.size}`).toBe(true);
    }
  });

  it("verifies every leaf in every tree up to size 8 with generated proofs", () => {
    for (let n = 1; n <= 8; n++) {
      const root = rootFromLeafHashes(leaves.slice(0, n));
      for (let i = 0; i < n; i++) {
        expect(verifyInclusion(i, n, leaves[i]!, inclusionProof(i, leaves.slice(0, n)), root)).toBe(true);
      }
    }
  });

  it("rejects a tampered leaf, a wrong index, a wrong size, a bad root and a padded proof", () => {
    const p = v.inclusionProofs[2]!;
    const proof = p.proof.map(fromHex);
    const root = fromHex(v.rootHashes[p.size]!);
    const leaf = leaves[p.leaf - 1]!;
    expect(verifyInclusion(p.leaf - 1, p.size, hashLeaf(fromHex("ff")), proof, root)).toBe(false);
    expect(verifyInclusion(p.leaf, p.size, leaf, proof, root)).toBe(false);
    expect(verifyInclusion(p.leaf - 1, p.size + 1, leaf, proof, root)).toBe(false);
    expect(verifyInclusion(p.leaf - 1, p.size, leaf, proof, fromHex(v.rootHashes[7]!))).toBe(false);
    expect(verifyInclusion(p.leaf - 1, p.size, leaf, [...proof, leaf], root)).toBe(false);
    expect(verifyInclusion(p.leaf - 1, p.size, leaf, proof.slice(1), root)).toBe(false);
    expect(verifyInclusion(8, 8, leaf, proof, root)).toBe(false);
    expect(() => inclusionProof(3, leaves.slice(0, 3))).toThrow();
  });
});

describe("consistency proofs", () => {
  it("generates the published consistency proofs", () => {
    for (const p of v.consistencyProofs) {
      expect(hexes(consistencyProof(p.size1, leaves.slice(0, p.size2))), `${p.size1} to ${p.size2}`).toEqual(p.proof);
    }
  });

  it("verifies the published consistency proofs", () => {
    for (const p of v.consistencyProofs) {
      const ok = verifyConsistency(
        p.size1,
        p.size2,
        fromHex(v.rootHashes[p.size1]!),
        fromHex(v.rootHashes[p.size2]!),
        p.proof.map(fromHex),
      );
      expect(ok, `${p.size1} to ${p.size2}`).toBe(true);
    }
  });

  it("verifies every pair of sizes up to 8 with generated proofs", () => {
    for (let n = 1; n <= 8; n++) {
      for (let m = 0; m <= n; m++) {
        const proof = consistencyProof(m, leaves.slice(0, n));
        const ok = verifyConsistency(m, n, rootFromLeafHashes(leaves.slice(0, m)), rootFromLeafHashes(leaves.slice(0, n)), proof);
        expect(ok, `${m} to ${n}`).toBe(true);
      }
    }
  });

  it("rejects swapped roots, a rewritten history and a truncated proof", () => {
    const p = v.consistencyProofs[2]!;
    const r1 = fromHex(v.rootHashes[p.size1]!);
    const r2 = fromHex(v.rootHashes[p.size2]!);
    const proof = p.proof.map(fromHex);
    expect(verifyConsistency(p.size1, p.size2, r2, r1, proof)).toBe(false);
    const rewritten = [...leaves.slice(0, 2), hashLeaf(fromHex("ff")), ...leaves.slice(3, 8)];
    expect(verifyConsistency(p.size1, p.size2, r1, rootFromLeafHashes(rewritten), proof)).toBe(false);
    expect(verifyConsistency(p.size1, p.size2, r1, r2, proof.slice(0, -1))).toBe(false);
    expect(verifyConsistency(p.size1, p.size2, r1, r2, [])).toBe(false);
    expect(verifyConsistency(p.size2, p.size1, r2, r1, proof)).toBe(false);
    expect(verifyConsistency(4, 4, r1, r2, [])).toBe(false);
  });
});
