/** Web Push crypto: the RFC 8291 test vector, a round trip a browser would decrypt, and the VAPID JWT. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { browserKeys, decryptPush, jwk } from "./push-test-utils";
import { b64url, encryptPayload, isPushEndpoint, pushTopic, rejectionReason, sendPush, unb64url, vapidAuthorization } from "./webpush";

const enc = new TextEncoder();

// RFC 8291 Appendix A.
const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

describe("RFC 8291 encryption", () => {
  it("matches the RFC's worked example byte for byte", async () => {
    const body = await encryptPayload(unb64url(RFC.plaintext), { p256dh: RFC.uaPublic, auth: RFC.auth }, { salt: unb64url(RFC.salt), asPublic: unb64url(RFC.asPublic), asPrivate: unb64url(RFC.asPrivate) });
    expect(b64url(body)).toBe(RFC.body);
  });

  it("the RFC's user agent can read it back", async () => {
    const uaPublic = unb64url(RFC.uaPublic);
    const privateKey = await crypto.subtle.importKey("jwk", jwk(uaPublic, unb64url(RFC.uaPrivate)), { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const out = await decryptPush(unb64url(RFC.body), { publicRaw: uaPublic, privateKey, auth: unb64url(RFC.auth) });
    expect(out).toEqual({ rs: 4096, text: "When I grow up, I want to be a watermelon" });
  });

  it("round-trips with fresh keys and a random salt each time", async () => {
    const ua = await browserKeys();
    const msg = JSON.stringify({ title: "Nueva publicación", body: "Blair escribió en el diario ✨" });
    const a = await encryptPayload(enc.encode(msg), { p256dh: ua.p256dh, auth: ua.authB64 });
    const b = await encryptPayload(enc.encode(msg), { p256dh: ua.p256dh, auth: ua.authB64 });
    expect(b64url(a)).not.toBe(b64url(b));
    expect((await decryptPush(a, ua)).text).toBe(msg);
  });

  it("refuses bad keys and oversized messages", async () => {
    const ua = await browserKeys();
    await expect(encryptPayload(enc.encode("x"), { p256dh: "AAAA", auth: ua.authB64 })).rejects.toThrow();
    await expect(encryptPayload(new Uint8Array(4000), { p256dh: ua.p256dh, auth: ua.authB64 })).rejects.toThrow(/too large/);
  });
});

describe("VAPID (RFC 8292)", () => {
  it("signs an ES256 JWT for the push service's origin that verifies with the public key", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    const d = ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!;
    const vapid = { publicKey: b64url(pub), privateKey: d, subject: "mailto:trip@example.com" };
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", vapid, 1_800_000_000);
    const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
    expect(m[4]).toBe(vapid.publicKey);
    expect(JSON.parse(new TextDecoder().decode(unb64url(m[1])))).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(new TextDecoder().decode(unb64url(m[2])))).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 43_200, sub: "mailto:trip@example.com" });
    const sig = unb64url(m[3]);
    expect(sig.length).toBe(64);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, sig, enc.encode(`${m[1]}.${m[2]}`));
    expect(ok).toBe(true);
  });
});

describe("push endpoints", () => {
  it("accepts the browsers' push services only", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/QH", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) expect(isPushEndpoint(ok), ok).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.com/fcm.googleapis.com", "https://fcm.googleapis.com.evil.com/x", "https://fcm.googleapis.com:8443/x", "https://user:pw@fcm.googleapis.com/x", "not a url", "https://169.254.169.254/"]) expect(isPushEndpoint(bad), bad).toBe(false);
  });
});

describe("the Topic header (RFC 8030 §5.4: at most 32 base64url characters, else the push service answers 400)", () => {
  afterEach(() => vi.restoreAllMocks());

  const keys = ["test", "document:doc-3f9a1c2e:en.1", "document:doc-3f9a1c2e:en.1+es-MX.2", "approval:outcome:cs-2027-01-05-swap-the-two-island-days", "prep-batch:blair@example.com:1x2y3z", "journal:p-1:3", "día ✨ / with spaces & symbols"];

  it("is the same short, safe shape for every kind of key", async () => {
    for (const key of keys) expect(await pushTopic(key), key).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("is the same for the same event, and different for two events, even when they only differ after 32 characters", async () => {
    expect(await pushTopic("document:doc-1:en.1")).toBe(await pushTopic("document:doc-1:en.1"));
    expect(new Set(await Promise.all(keys.map(pushTopic))).size).toBe(keys.length);
    const long = "approval:outcome:cs-2027-01-05-swap-the-two-island-days";
    expect(await pushTopic(`${long}-a`)).not.toBe(await pushTopic(`${long}-b`));
    // A key is not its stripped form either: "a:b" and "ab" are two events.
    expect(await pushTopic("a:b")).not.toBe(await pushTopic("ab"));
  });

  it("is what a push carries, never the key itself; no topic, no header", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const vapid = { publicKey: b64url(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)), privateKey: ((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey).d!, subject: "mailto:trip@example.com" };
    const ua = await browserKeys();
    const target = { endpoint: "https://web.push.apple.com/QH", p256dh: ua.p256dh, auth: ua.authB64 };
    const sent: Headers[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(new Headers(init?.headers));
      return new Response(null, { status: 201 });
    });
    const key = "document:doc-3f9a1c2e:en.1";
    expect(await sendPush(target, { title: "x", tag: key }, vapid, { topic: key })).toBe("ok");
    expect(sent[0].get("topic")).toBe(await pushTopic(key));
    expect(sent[0].get("ttl")).toBe("86400");
    expect(sent[0].get("urgency")).toBe("normal");
    expect(await sendPush(target, { title: "x" }, vapid)).toBe("ok");
    expect(sent[1].has("topic")).toBe(false);
  });
});

describe("a refused push", () => {
  it("keeps the push service's reason code", async () => {
    expect(await rejectionReason(new Response(JSON.stringify({ reason: "VapidPkHashMismatch" }), { status: 400 }))).toBe("VapidPkHashMismatch");
    expect(await rejectionReason(new Response("BadJwtToken", { status: 403 }))).toBe("BadJwtToken");
  });
  it("keeps nothing that is not a short word of letters", async () => {
    expect(await rejectionReason(new Response(JSON.stringify({ reason: "see https://example.org/a?b=1" }), { status: 400 }))).toBe("other");
    expect(await rejectionReason(new Response("<html>Bad Request</html>", { status: 400 }))).toBe("other");
    expect(await rejectionReason(new Response(null, { status: 400 }))).toBe("other");
    expect(await rejectionReason(new Response(JSON.stringify({ reason: "x".repeat(41) }), { status: 400 }))).toBe("other");
  });
});
