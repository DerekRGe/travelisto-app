# Attaching a trip's hostname

The Worker has no Cloudflare API token, so the app never calls the Cloudflare API and a new trip's hostname is attached by hand (decided 2026-12-04, `docs/decisions.md`). A new trip waits as "address being set up" until you add its hostname to the Worker in the dashboard. The app then checks that the address reaches it and serves that trip, and only then sets the trip live and sends the people it was waiting to invite.

The portal's hostname is attached the same way, once ([self-hosting.md](self-hosting.md) step 5). This page is for every trip after that.

## 1. The steps, for each new trip

1. Someone with the `trips.create` grant makes the trip in the portal. It is created, owned and listed, with the note "Address being set up". Nobody is emailed yet.
2. A platform admin opens the portal's **Admin** page (`/admin`). Under "Waiting for an address" the trip is listed with its address and how long it has waited.
3. In the Cloudflare dashboard, add that exact hostname to your Worker as a Custom Domain: **Workers & Pages, your Worker, Settings, Domains & Routes, Add, Custom Domain**. Type the hostname and press **Add Custom Domain**. Cloudflare creates the DNS record and the certificate. The menu names move: use the wording the dashboard shows ([Cloudflare's page](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)).
4. Add only exact hostnames, never a wildcard, and only on your own Worker.
5. Open `https://<hostname>` in a browser first. A certificate error (`ERR_SSL_VERSION_OR_CIPHER_MISMATCH`) in the first minute or two means the certificate is still being issued: wait and reload. The next step can pass before the browser can open the address, and it emails the people who are waiting.
6. Back on the Admin page press **Check the address**. The app asks `https://<hostname>/api/address-proof` for a proof (section 2). When it is right the trip goes live and the invitations that were waiting go out. The trip's owner can do the same from the portal with "Try the address again".
7. Give it a minute or two if the check says it does not reach the service yet.

**If the check cannot pass.** The name may take long to serve, or the check may not reach it from inside Cloudflare (section 4). Open the hostname in a browser. If the trip's sign-in page appears, the address works. Press **Mark as attached** on the Admin page and confirm. It does what a passed check does (live, invitations sent) and logs `trip.address_forced` as a warning with the trip id and your account id, so a forced step is always visible. Do not use it for an address you have not seen working.

Labels already in use on your zone by other apps are listed in the optional `RESERVED_LABELS` setting, so nobody can choose them ([configuration.md](configuration.md)). The app cannot see the zone, so you keep this list.

## 2. How the app confirms an address

`GET /api/address-proof?c=<challenge>` is the one route a trip's own hostname answers before sign-in, whether the trip is pending or live (`app/worker/address-proof.ts`). The answer is `{ "proof": <HMAC-SHA256 over challenge, hostname and trip id> }`, base64url. The key is derived from the deployment's sign-in secret (`BETTER_AUTH_SECRET`) with the fixed label `trip-engine/address-proof/v1`; the secret itself is never used raw. The route is rate limited (30 a minute per hostname), refuses a challenge that is not 16 to 64 URL-safe characters, answers nothing about the trip (no id, no name), and is useless without the key. A hostname that is not a trip still gets the Worker's bare 404, and the portal host does not have the route.

`attach(hostname)` makes one request: a GET to `https://<hostname>/api/address-proof?c=<fresh random challenge>`, 5 seconds at most, redirects not followed. It computes the proof itself and compares in constant time. A match is ok. Anything else is `not_configured` (another app answered, a redirect, a non-200, a wrong or unreadable body). No connection or no answer in time is `unavailable`. Another app on the same hostname cannot pass, because it does not hold the key. `attach` makes no other request.

## 3. Why there is no token

- The write that attaches a Custom Domain (`PUT /accounts/{account_id}/workers/domains`) needs "Workers Editor, Workers Admin or Workers Scripts Write" ([API reference](https://developers.cloudflare.com/api/resources/workers/subresources/domains/methods/update/)). Workers Scripts is an **account-wide** permission, so a token that can attach a hostname can also change any Worker on the account.
- Cloudflare says Custom Domains do not support per-Worker roles ([authorization](https://developers.cloudflare.com/workers/authorization/)), and tokens are scoped to an account and a zone, never to one Worker or one hostname.
- So the narrowest token that works could, if the app's code or secrets were ever compromised, change any other Worker on the account. One dashboard step per trip is a better price than that risk for a handful of trips.
- A wildcard route, which would need no per-trip step, is not used.

## 4. What is not known

- **Why the check sometimes fails for an address that works.** A Worker can reach its own Custom Domain: on a new copy (2026-12-29) the check passed a minute or two after the hostname was attached, about a minute before the browser could open it. On the first real trip it had failed while the hostname loaded in a browser. Cloudflare's Custom Domains page does not say what happens when a Worker fetches its own Custom Domain, so try the check again after a few minutes, then use "Mark as attached" once you have seen the address load.
- How long a new Custom Domain takes to serve (Cloudflare gives no figure).
- Whether a request to the hostname from the app is counted or limited differently from one from a browser.

The check itself is covered in Worker tests against a fake `fetch` (`app/worker/address-proof.test.ts`).

## 5. Removing an address

A trip's hostname is not removed when a trip is deleted: the app has no Cloudflare token. Detach the unused Custom Domain in the dashboard, on your own Worker only.
