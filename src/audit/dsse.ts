/**
 * DSSE envelopes (secure-systems-lab/dsse, protocol.md) signed with Ed25519
 * through node:crypto. No third-party crypto.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

export const IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";

const Base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, "expected standard base64");

export const Envelope = z.object({
  payload: Base64,
  payloadType: z.string().min(1),
  signatures: z
    .array(z.object({ keyid: z.string(), sig: Base64.min(1) }))
    .min(1),
});
export type Envelope = z.infer<typeof Envelope>;

/** Pre-Authentication Encoding: "DSSEv1" SP LEN(type) SP type SP LEN(body) SP body. */
export function pae(payloadType: string, body: Uint8Array): Buffer {
  const typeBytes = Buffer.from(payloadType, "utf8");
  return Buffer.concat([
    Buffer.from(`DSSEv1 ${typeBytes.length} `, "utf8"),
    typeBytes,
    Buffer.from(` ${body.length} `, "utf8"),
    body,
  ]);
}

export function loadPrivateKey(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`expected an Ed25519 key, got ${key.asymmetricKeyType}`);
  return key;
}

export function loadPublicKey(pem: string): KeyObject {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error(`expected an Ed25519 key, got ${key.asymmetricKeyType}`);
  return key;
}

/** keyid: hex sha256 of the SPKI DER encoding of the public key. */
export function keyIdOf(key: KeyObject): string {
  const pub = key.type === "private" ? createPublicKey(key) : key;
  const der = pub.export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}

export function signEnvelope(body: Uint8Array, payloadType: string, privateKey: KeyObject): Envelope {
  const sig = sign(null, pae(payloadType, body), privateKey);
  return {
    payload: Buffer.from(body).toString("base64"),
    payloadType,
    signatures: [{ keyid: keyIdOf(privateKey), sig: sig.toString("base64") }],
  };
}

export type VerifyResult =
  | { ok: true; keyid: string; payload: Buffer; payloadType: string }
  | { ok: false; reason: string };

/**
 * Verify an envelope against trusted public keys. Succeeds when at least one
 * signature whose keyid is trusted verifies over PAE(payloadType, payload).
 */
export function verifyEnvelope(input: unknown, trusted: readonly KeyObject[]): VerifyResult {
  const parsed = Envelope.safeParse(input);
  if (!parsed.success) return { ok: false, reason: `malformed envelope: ${parsed.error.issues[0]?.message ?? "unknown"}` };
  const env = parsed.data;
  const payload = Buffer.from(env.payload, "base64");
  if (payload.toString("base64") !== env.payload) return { ok: false, reason: "payload is not canonical base64" };
  const keys = new Map(trusted.map((k) => [keyIdOf(k), k.type === "private" ? createPublicKey(k) : k]));
  const message = pae(env.payloadType, payload);
  for (const s of env.signatures) {
    const key = keys.get(s.keyid);
    if (!key) continue;
    if (verify(null, message, key, Buffer.from(s.sig, "base64"))) {
      return { ok: true, keyid: s.keyid, payload, payloadType: env.payloadType };
    }
  }
  return { ok: false, reason: "no trusted signature verified" };
}

/** Canonical bytes of an envelope as stored in the log (the leaf data). */
export function envelopeBytes(env: Envelope): Buffer {
  return Buffer.from(
    JSON.stringify({ payload: env.payload, payloadType: env.payloadType, signatures: env.signatures.map((s) => ({ keyid: s.keyid, sig: s.sig })) }),
    "utf8",
  );
}
