---
name: dsse-intoto
description: Building in-toto Statement v1 payloads and signing them in DSSE envelopes with Ed25519 via node:crypto. Use for src/audit/statement.ts and dsse.ts.
---

# DSSE and in-toto

Statement: `{"_type": "https://in-toto.io/Statement/v1", "subject": [...], "predicateType": "...", "predicate": {...}}` (in-toto/attestation `spec/v1/statement.md`). Predicate types: `https://github.com/guglxni/lucubra/predicates/assessment/v0.1` for receipts; `https://openvex.dev/ns` for VEX attestations.

Envelope: `{"payload": base64(body), "payloadType": "application/vnd.in-toto+json", "signatures": [{"keyid": "...", "sig": base64(sig)}]}`.

PAE (dsse `protocol.md`), byte exact:

```ts
const pae = (type: string, body: Buffer) => Buffer.concat([
  Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${body.length} `), body,
]);
```

Sign: `crypto.sign(null, pae(type, body), privateKey)` with an Ed25519 key. Verify: `crypto.verify(null, pae(type, body), publicKey, sig)`.

Tests: fixed test key committed under `test/vectors/` (clearly named test-only), exact PAE bytes, round trip, and failure on a one-byte change of type or body. Never load the real key in tests. `keyid` = sha256 of the SPKI DER public key, hex.
