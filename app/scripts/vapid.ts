/**
 * Make a VAPID key pair for Web Push (worker/notify.ts). Prints the two values to set as Worker secrets:
 *
 *   cd app && npx tsx scripts/vapid.ts
 *   npx wrangler secret put VAPID_PUBLIC_KEY    # paste the public key
 *   npx wrangler secret put VAPID_PRIVATE_KEY   # paste the private key
 *   npx wrangler secret put VAPID_SUBJECT       # mailto:you@example.com
 *
 * Make a pair once and keep it: a new public key cuts off every phone that already said yes, until each
 * person turns notifications on again. Nothing is written to disk.
 */
import { b64url, unb64url } from "../worker/webpush";

const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const pub = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
const priv = unb64url(jwk.d!);

console.log(`VAPID_PUBLIC_KEY=${b64url(pub)}`);
console.log(`VAPID_PRIVATE_KEY=${b64url(priv)}`);
