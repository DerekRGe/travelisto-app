/** Test-only: a browser's side of Web Push (keys, and decrypting what the worker sent), written apart from worker/webpush.ts. */
import { expect } from "vitest";
import { b64url } from "./webpush";

const enc = new TextEncoder();

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
const cat = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of p) (o.set(x, i), (i += x.length));
  return o;
};
const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) => (await hmac(await hmac(salt, ikm), cat(info, new Uint8Array([1])))).slice(0, n);
export const jwk = (pub: Uint8Array, d?: Uint8Array): JsonWebKey => ({ kty: "EC", crv: "P-256", x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)), ...(d ? { d: b64url(d) } : {}) });

/** What a browser does with the body (RFC 8291 from the user agent's side), written separately from the sender. */
export async function decryptPush(body: Uint8Array<ArrayBuffer>, ua: { publicRaw: Uint8Array<ArrayBuffer>; privateKey: CryptoKey; auth: Uint8Array<ArrayBuffer> }) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const asKey = await crypto.subtle.importKey("raw", asPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], ua.privateKey, 256));
  const ikm = await hkdf(ua.auth, secret, cat(enc.encode("WebPush: info\0"), ua.publicRaw, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, body.slice(21 + idlen)));
  expect(plain[plain.length - 1]).toBe(2);
  return { rs, text: new TextDecoder().decode(plain.slice(0, -1)) };
}

export async function browserKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const publicRaw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { publicRaw, privateKey: pair.privateKey, auth, p256dh: b64url(publicRaw), authB64: b64url(auth) };
}
