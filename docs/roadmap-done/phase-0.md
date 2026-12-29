# Roadmap, finished: phase 0

_Finished tasks moved from [`roadmap.md`](../roadmap.md), text unchanged and in their original order. The phase's done-when, status and any open task are in that file. Paths in the text are written as they were there: relative to `docs/`._

## Phase 0. Trials (a few days)

Throwaway code under `trials/`, each with a short `RESULT.md` saying what was run, what happened and the recommendation. The point is to settle three unknowns before any engine code is written.

- [x] **0.1 Per-trip database.** A Worker with a SQLite Durable Object per trip. Apply the first per-trip app's 48 migrations inside it and run a handful of its real queries through a thin adapter that offers D1's `prepare/bind/all/first/run` shape.
  - Done when: `RESULT.md` states whether the migrations apply unchanged, how much of that app's `app/worker/db.ts` the adapter covers, which Workers plan is required, and a yes or no on going per-trip. If no, it describes the shared-database fallback.
  - Result (2026-12-04, `trials/0.1-trip-database/RESULT.md`): yes. The 48 migrations apply unchanged, the adapter covers every database call that app's worker makes, and Workers Free is enough. Not measured: latency of Worker-to-database calls in production.
- [x] **0.2 Sign-in.** Better Auth in a Worker on D1 (Drizzle adapter) with emailed codes, and a session cookie on the parent domain that is accepted at two different subdomains.
  - Done when: a Worker test signs in at one hostname and is recognised at another; `RESULT.md` lists the exact packages and versions, the tables created, and how invitation-only account creation is enforced.
  - Result (2026-12-04, `trials/0.2-sign-in/RESULT.md`): works. Better Auth 1.7.29 uses the D1 binding directly, so the Drizzle adapter is not needed. One `__Secure-` cookie on the parent domain is accepted at a second subdomain. Invitation-only is enforced by a rule on account creation plus a check before any code is sent. Not verified: real browsers, real email, a real domain.
- [x] **0.3 Theme per request.** One built app served under two hostnames with different colours, fonts, manifest and icon, using CSS variables and a per-request nonce in the security header.
  - Done when: screenshots of both hostnames from the same deploy, and the security header shown with no `unsafe-inline`.
  - Result (2026-12-04, `trials/0.3-theme-per-request/RESULT.md`): works. One build and one Worker serve two hostnames with different colours, fonts, manifest and icon; the header carries a fresh nonce per request and no `unsafe-inline`. The screenshots are from one local build and one local Worker, not a Cloudflare deploy. Not verified: a deploy, phones, Safari.
- [x] **0.4 Small checks.** A wildcard Email Routing rule to a Worker; whether specific routes beat a wildcard route on the same zone; current free-plan limits for Durable Objects, D1 and Resend.
  - Done when: each is answered in `trials/RESULT.md` with the source page and the date checked.
  - Result (2026-12-04): one plus-addressed booking address serves every trip (a catch-all works on the apex only); a specific route beats a wildcard route, but the docs do not settle a wildcard route against a live app's Custom Domain, so the engine uses exact hostnames until that is tested; free-plan limits are in the table.
- [x] **0.5 Write up.** Update `architecture.md` and `decisions.md` with what the trials settled; remove "to be confirmed" wording.
