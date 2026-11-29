// Hashing and Ed25519 for the room protocol, on WebCrypto only, so the same code runs in Node and in
// a browser. Everything here is async because WebCrypto is. Node's sync `hashEvent` in
// `@fledge/core/node` gives the same hashes.
import { canonicalJson } from "../canonicalJson.ts";
import type { UnhashedEvent } from "../events.ts";

const subtle = () => {
  const api = globalThis.crypto?.subtle;
  if (api === undefined) throw new Error("WebCrypto (crypto.subtle) is not available here.");
  return api;
};

/** A copy on a plain ArrayBuffer, which every WebCrypto typing accepts. */
const plain = (input: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(input.length);
  copy.set(input);
  return copy;
};

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => plain(new TextEncoder().encode(text));

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error("Not lower-case hex.");
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** RFC 4648 base64url without `=` padding. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!;
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += B64URL[a >> 2]!;
    out += B64URL[((a & 3) << 4) | ((b ?? 0) >> 4)]!;
    if (b !== undefined) out += B64URL[((b & 15) << 2) | ((c ?? 0) >> 6)]!;
    if (c !== undefined) out += B64URL[c & 63]!;
  }
  return out;
}

/** Strict: only the base64url alphabet, no padding, no stray bits. Throws otherwise. */
export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error("Not base64url.");
  const values = Array.from(text, (char) => B64URL.indexOf(char));
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let buffer = 0;
  let index = 0;
  for (const value of values) {
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  if ((buffer & ((1 << bits) - 1)) !== 0) throw new Error("Not canonical base64url.");
  return out;
}

export async function sha256(input: string | Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const data = typeof input === "string" ? utf8(input) : plain(input);
  return new Uint8Array(await subtle().digest("SHA-256", data));
}

/** sha256 of the UTF-8 bytes (of a string) as lower-case hex. */
export const sha256HexAsync = async (input: string | Uint8Array): Promise<string> => toHex(await sha256(input));

/** The canonical JSON an event's hash covers: every field but `hash`. */
export const eventHashInput = (event: UnhashedEvent): string => {
  const { v, session, seq, ts, source, type, provider, data, prev } = event;
  return canonicalJson({ v, session, seq, ts, source, type, provider, data, prev });
};

/** Browser-safe twin of `hashEvent` from `@fledge/core/node`; same result. */
export const eventHash = (event: UnhashedEvent): Promise<string> => sha256HexAsync(eventHashInput(event));

// Ed25519 ----------------------------------------------------------------------------------------

/** DER prefix that wraps a 32-byte Ed25519 seed as PKCS#8 (RFC 8410). */
const PKCS8_ED25519_PREFIX = fromHex("302e020100300506032b657004220420");

async function importPrivateKey(seed: Uint8Array) {
  if (seed.length !== 32) throw new Error("An Ed25519 private key is a 32-byte seed.");
  const der = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
  der.set(PKCS8_ED25519_PREFIX);
  der.set(seed, PKCS8_ED25519_PREFIX.length);
  return subtle().importKey("pkcs8", der, { name: "Ed25519" }, true, ["sign"]);
}

/** The 32-byte public key of a 32-byte Ed25519 seed. */
export async function ed25519PublicKey(seed: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await importPrivateKey(seed);
  const jwk = await subtle().exportKey("jwk", key);
  if (typeof jwk.x !== "string") throw new Error("WebCrypto returned no public key.");
  return fromBase64Url(jwk.x);
}

/** Ed25519 signature (64 bytes) of `message` with the key whose seed is `seed`. */
export async function ed25519Sign(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await importPrivateKey(seed);
  return new Uint8Array(await subtle().sign({ name: "Ed25519" }, key, plain(message)));
}

/** False, never a throw, for a malformed key or signature. */
export async function ed25519Verify(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false;
  try {
    const key = await subtle().importKey("raw", plain(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await subtle().verify({ name: "Ed25519" }, key, plain(signature), plain(message));
  } catch {
    return false;
  }
}

/** A witness key's id: the first 16 hex characters of sha256 of its raw 32-byte public key. */
export const witnessKeyId = async (publicKey: Uint8Array): Promise<string> =>
  (await sha256HexAsync(publicKey)).slice(0, 16);
