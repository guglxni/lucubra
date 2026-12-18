---
name: merkle-log
description: The RFC 9162 Merkle tree, inclusion and consistency proofs, signed tree heads and lucubra verify. Use for src/audit/merkle.ts, sth.ts, verify.ts.
---

# Merkle evidence log

Definitions and proofs: docs/math/05-merkle-log.md. Implement from RFC 9162 sections 2.1.1 to 2.1.4 text.

- Leaf hash `H(0x00 || envelopeBytes)`, node hash `H(0x01 || left || right)`, `H` = SHA-256, empty tree `H()`.
- Split at `k` = largest power of two smaller than `n`.
- Store leaves at `evidence/leaves/NNNNNN.dsse.json` (zero-padded index) and tree heads at `evidence/sth/NNNNNN.json` on the `evidence` branch. Append only. Never force-push that branch.
- STH JSON: `{ size, rootHash (hex), timestamp, signature }`, signed with the same Ed25519 key over a canonical JSON of the first three fields.

Tests (`test/merkle.test.ts`): RFC 9162 section 2.1.5 seven-leaf example; transparency-dev/merkle `testonly` vectors ported to `test/vectors/rfc9162.ts` with an Apache-2.0 notice; tampered leaf fails; truncated log fails consistency.

`lucubra verify` steps are listed at the end of the math note. Exit non-zero on any failure and print which leaf or STH failed.
