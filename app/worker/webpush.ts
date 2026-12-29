/**
 * Web Push with nothing but WebCrypto (works in workerd and Node): RFC 8291 message encryption (aes128gcm,
 * RFC 8188, one record) and RFC 8292 VAPID (an ES256 JWT that tells the push service who is sending).
 *
 * Keys are base64url: the VAPID public key is the 65-byte uncompressed P-256 point the browser gets as
 * `applicationServerKey`, the private key is the 32-byte scalar `d` (app/scripts/vapid.ts makes a pair).
 */
import { log } from "./log";

const enc = new TextEncoder();
/** UTF-8 bytes on a plain ArrayBuffer (what WebCrypto's types want). */
const utf8 = (s: string) => new Uint8Array(enc.encode(s));

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const clean = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(clean + "===".slice((clean.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
/** HKDF with a single output block (every length used here is ≤ 32). */
async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

/** A P-256 key from its raw parts: the 65-byte public point, and optionally the 32-byte private scalar. */
function p256Jwk(publicRaw: Uint8Array, d?: Uint8Array): JsonWebKey {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error("not an uncompressed P-256 public key");
  return { kty: "EC", crv: "P-256", x: b64url(publicRaw.slice(1, 33)), y: b64url(publicRaw.slice(33, 65)), ...(d ? { d: b64url(d) } : {}), ext: true };
}

export interface PushTarget {
  endpoint: string;
  /** base64url */
  p256dh: string;
  /** base64url */
  auth: string;
}

/** Fixed inputs, for the RFC 8291 test vector only. Real messages always use a fresh key and salt. */
export interface EncryptOverrides {
  salt?: Uint8Array<ArrayBuffer>;
  /** Application server ephemeral key pair, raw parts. */
  asPublic?: Uint8Array<ArrayBuffer>;
  asPrivate?: Uint8Array<ArrayBuffer>;
}

const RECORD_SIZE = 4096;

/** RFC 8291 §3–4: the aes128gcm body for one push message. */
export async function encryptPayload(message: Uint8Array, target: Pick<PushTarget, "p256dh" | "auth">, o: EncryptOverrides = {}): Promise<Uint8Array<ArrayBuffer>> {
  const plaintext = new Uint8Array(message);
  const uaPublic = unb64url(target.p256dh);
  const authSecret = unb64url(target.auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("bad subscription keys");
  // A message must fit one record: payload + delimiter + 16-byte tag + 86-byte header ≤ 4096.
  if (plaintext.length > RECORD_SIZE - 86 - 16 - 1) throw new Error("push payload too large");

  let asPublic: Uint8Array<ArrayBuffer>;
  let asPrivateKey: CryptoKey;
  if (o.asPublic && o.asPrivate) {
    asPublic = o.asPublic;
    asPrivateKey = await crypto.subtle.importKey("jwk", p256Jwk(o.asPublic, o.asPrivate), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  } else {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    asPrivateKey = pair.privateKey;
  }
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as unknown as Parameters<SubtleCrypto["deriveBits"]>[0], asPrivateKey, 256));

  // §3.3–3.4: combine the shared secret with the browser's auth secret, then RFC 8188's key and nonce.
  const keyInfo = concat(utf8("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = o.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, utf8("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, utf8("Content-Encoding: nonce\0"), 12);

  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record, so it is the last one: delimiter 0x02, no padding.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(16 + 4 + 1);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

export interface Vapid {
  publicKey: string;
  privateKey: string;
  /** mailto: or https: contact for the push service (RFC 8292 §2.1). */
  subject: string;
}

/** RFC 8292: the Authorization header for one push service origin. */
export async function vapidAuthorization(endpoint: string, vapid: Vapid, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const aud = new URL(endpoint).origin;
  const header = b64url(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(utf8(JSON.stringify({ aud, exp: nowSeconds + 12 * 3600, sub: vapid.subject })));
  const key = await crypto.subtle.importKey("jwk", p256Jwk(unb64url(vapid.publicKey), unb64url(vapid.privateKey)), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  // WebCrypto's ECDSA signature is already JOSE's r‖s form.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(`${header}.${claims}`)));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${vapid.publicKey}`;
}

export type PushOutcome = "ok" | "gone" | "failed";

/** Send one message. "gone" (404/410) means the subscription is dead and should be removed. Never throws. */
export async function sendPush(target: PushTarget, payload: unknown, vapid: Vapid, opts: { ttl?: number; urgency?: "normal" | "high"; topic?: string } = {}): Promise<PushOutcome> {
  try {
    const body = await encryptPayload(utf8(JSON.stringify(payload)), target);
    const headers: Record<string, string> = {
      authorization: await vapidAuthorization(target.endpoint, vapid),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(opts.ttl ?? 86_400),
      urgency: opts.urgency ?? "normal",
    };
    // A topic replaces an undelivered earlier message with the same one.
    if (opts.topic) headers.topic = await pushTopic(opts.topic);
    const res = await log.outbound(pushHost(target.endpoint), () => fetch(target.endpoint, { method: "POST", headers, body }), { target: "web_push" });
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) log.warn("push.rejected", { host: pushHost(target.endpoint), reason: await rejectionReason(res) });
    return res.ok ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * The `Topic` header for an event's key: the first 16 bytes of its SHA-256 in base64url, always 22 characters. RFC 8030 §5.4 allows
 * at most 32 characters of the base64url alphabet and tells a push service to answer 400 to anything else, so the key itself
 * (`document:<id>:en.1`, of any length, with any characters) is never sent: every kind's topic has the same shape, the same event
 * gives the same topic (an undelivered earlier copy is replaced), and two events never share one because a long key was cut short.
 */
export async function pushTopic(key: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(key))).slice(0, 16));
}

/**
 * Why a push service refused a message: the code in its answer (`{"reason":"VapidPkHashMismatch"}`), so a run of refusals can be
 * told apart in the logs. Only a short word of letters is kept: the answer is another service's text.
 */
export async function rejectionReason(res: Response): Promise<string> {
  try {
    const text = (await res.text()).slice(0, 2000);
    let reason: unknown;
    try {
      reason = (JSON.parse(text) as { reason?: unknown }).reason;
    } catch {
      reason = text.trim();
    }
    return typeof reason === "string" && /^[A-Za-z]{1,40}$/.test(reason) ? reason : "other";
  } catch {
    return "other";
  }
}

/** Push services the browsers use. The worker only ever posts to these (a subscription is a URL anyone signed in can send). */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];
/** The push service's own domain (`push.apple.com`), never the subscription URL: it identifies a device. */
function pushHost(endpoint: string): string {
  try {
    const host = new URL(endpoint).hostname;
    return PUSH_HOSTS.find((h) => host === h || host.endsWith(`.${h}`)) ?? "push-service";
  } catch {
    return "push-service";
  }
}
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
    return PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}
