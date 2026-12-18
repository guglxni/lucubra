/**
 * Signed tree heads: Ed25519 over canonical JSON of { size, rootHash, timestamp }.
 */
import { sign, verify, type KeyObject, createPublicKey } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "./canonical.ts";
import { keyIdOf } from "./dsse.ts";

export const TreeHead = z.object({
  size: z.number().int().nonnegative(),
  rootHash: z.string().regex(/^[a-f0-9]{64}$/),
  timestamp: z.iso.datetime(),
});

export const SignedTreeHead = TreeHead.extend({
  keyid: z.string().regex(/^[a-f0-9]{64}$/),
  signature: z.string().min(1),
});

export type TreeHead = z.infer<typeof TreeHead>;
export type SignedTreeHead = z.infer<typeof SignedTreeHead>;

function message(head: TreeHead): Buffer {
  return Buffer.from(canonicalJson({ rootHash: head.rootHash, size: head.size, timestamp: head.timestamp }), "utf8");
}

export function signTreeHead(head: TreeHead, privateKey: KeyObject): SignedTreeHead {
  const h = TreeHead.parse(head);
  return { ...h, keyid: keyIdOf(privateKey), signature: sign(null, message(h), privateKey).toString("base64") };
}

export function verifyTreeHead(input: unknown, trusted: readonly KeyObject[]): boolean {
  const parsed = SignedTreeHead.safeParse(input);
  if (!parsed.success) return false;
  const sth = parsed.data;
  const key = trusted.find((k) => keyIdOf(k) === sth.keyid);
  if (!key) return false;
  const pub = key.type === "private" ? createPublicKey(key) : key;
  return verify(null, message(sth), pub, Buffer.from(sth.signature, "base64"));
}
