/**
 * Checks Lucubra's signed log in the browser: every Ed25519 signature, then the
 * RFC 9162 Merkle root. Same rules as `lucubra verify`, written on WebCrypto.
 */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.codePointAt(0));
export const toBase64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(""));
export const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const sha256 = async (...parts) => new Uint8Array(await crypto.subtle.digest("SHA-256", concat(...parts)));

/** The exact bytes a DSSE signature covers. */
function signedBytes(type, body) {
  return concat(encoder.encode(`DSSEv1 ${encoder.encode(type).length} ${type} ${body.length} `), body);
}

/** The bytes the log hashes for one entry. */
function entryBytes(entry) {
  const signatures = entry.signatures.map(({ keyid, sig }) => ({ keyid, sig }));
  return encoder.encode(JSON.stringify({ payload: entry.payload, payloadType: entry.payloadType, signatures }));
}

export const readEntry = (entry) => JSON.parse(decoder.decode(fromBase64(entry.payload)));

/** Returns a copy of an entry whose text was changed and whose signature was not. */
export function tamper(entry, from, to) {
  const text = decoder.decode(fromBase64(entry.payload));
  if (!text.includes(from)) throw new Error(`the entry does not contain ${from}`);
  return { ...entry, payload: toBase64(encoder.encode(text.replace(from, to))) };
}

/** Builds the tree level by level so the page can draw it. The last level is the root. */
export async function buildTree(entries) {
  const build = async (from, to) => {
    if (to - from === 1) return { from, to, hash: await sha256(Uint8Array.of(0), entryBytes(entries[from])), children: [] };
    let split = 1;
    while (split * 2 < to - from) split *= 2;
    const children = [await build(from, from + split), await build(from + split, to)];
    return { from, to, hash: await sha256(Uint8Array.of(1), children[0].hash, children[1].hash), children };
  };
  return build(0, entries.length);
}

/** `onEntry(index, ok)` runs after each signature check. Throws when the browser has no Ed25519. */
export async function checkLog({ publicKey, leaves, head }, onEntry = () => {}) {
  const key = await crypto.subtle.importKey("spki", fromBase64(publicKey), { name: "Ed25519" }, false, ["verify"]);
  const verify = (signature, message) => crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64(signature), message);
  const signatures = [];
  for (const [index, entry] of leaves.entries()) {
    const ok = await verify(entry.signatures[0].sig, signedBytes(entry.payloadType, fromBase64(entry.payload)));
    signatures.push(ok);
    await onEntry(index, ok);
  }
  const tree = await buildTree(leaves);
  const headMessage = encoder.encode(JSON.stringify({ rootHash: head.rootHash, size: head.size, timestamp: head.timestamp }));
  const headSigned = await verify(head.signature, headMessage);
  const rootMatches = head.size === leaves.length && toHex(tree.hash) === head.rootHash;
  return { ok: signatures.every(Boolean) && headSigned && rootMatches, signatures, headSigned, rootMatches, tree };
}
