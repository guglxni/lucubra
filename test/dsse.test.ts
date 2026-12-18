import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  IN_TOTO_PAYLOAD_TYPE,
  envelopeBytes,
  keyIdOf,
  loadPrivateKey,
  loadPublicKey,
  pae,
  signEnvelope,
  verifyEnvelope,
} from "../src/audit/dsse.ts";
import { TEST_ONLY_PRIVATE_KEY_PEM, TEST_ONLY_PUBLIC_KEY_PEM } from "./vectors/test-only-ed25519.ts";

const priv = loadPrivateKey(TEST_ONLY_PRIVATE_KEY_PEM);
const pub = loadPublicKey(TEST_ONLY_PUBLIC_KEY_PEM);
const body = Buffer.from(JSON.stringify({ _type: "https://in-toto.io/Statement/v1", hello: "night" }));

describe("PAE", () => {
  it("matches the example in the DSSE protocol spec", () => {
    expect(pae("http://example.com/HelloWorld", Buffer.from("hello world")).toString("utf8")).toBe(
      "DSSEv1 29 http://example.com/HelloWorld 11 hello world",
    );
  });

  it("counts bytes, not characters", () => {
    expect(pae("t", Buffer.from("é")).toString("utf8")).toBe("DSSEv1 1 t 2 é");
  });
});

describe("keys", () => {
  it("derives the same keyid from the private and public halves", () => {
    expect(keyIdOf(priv)).toBe(keyIdOf(pub));
    expect(keyIdOf(pub)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("refuses non-Ed25519 keys", () => {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(() => loadPrivateKey(pem)).toThrow(/Ed25519/);
  });
});

describe("sign and verify", () => {
  it("round-trips", () => {
    const env = signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv);
    const r = verifyEnvelope(env, [pub]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.payload.equals(body)).toBe(true);
      expect(r.keyid).toBe(keyIdOf(pub));
    }
  });

  it("is deterministic for Ed25519", () => {
    expect(envelopeBytes(signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv)).equals(envelopeBytes(signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv)))).toBe(true);
  });

  it("fails on a one-byte change of body or type", () => {
    const env = signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv);
    const tampered = Buffer.from(body);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 3) ^ 1, tampered.length - 3);
    expect(verifyEnvelope({ ...env, payload: tampered.toString("base64") }, [pub]).ok).toBe(false);
    expect(verifyEnvelope({ ...env, payloadType: IN_TOTO_PAYLOAD_TYPE + "x" }, [pub]).ok).toBe(false);
  });

  it("fails with an untrusted key, an empty signature list or junk input", () => {
    const env = signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv);
    const other = generateKeyPairSync("ed25519").publicKey;
    expect(verifyEnvelope(env, [other]).ok).toBe(false);
    expect(verifyEnvelope({ ...env, signatures: [] }, [pub]).ok).toBe(false);
    expect(verifyEnvelope("not an envelope", [pub]).ok).toBe(false);
  });

  it("fails when a trusted keyid carries a forged signature", () => {
    const env = signEnvelope(body, IN_TOTO_PAYLOAD_TYPE, priv);
    const forged = { ...env, signatures: [{ keyid: keyIdOf(pub), sig: Buffer.alloc(64, 7).toString("base64") }] };
    expect(verifyEnvelope(forged, [pub]).ok).toBe(false);
  });
});
