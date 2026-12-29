# Roadmap, finished: phase 2

_Finished tasks moved from [`roadmap.md`](../roadmap.md), text unchanged and in their original order. The phase's done-when, status and any open task are in that file. Paths in the text are written as they were there: relative to `docs/`._

## Phase 2. Accounts and portal (2–3 weeks)

- [x] 2.1 Better Auth sign-in: emailed code first; Google, Apple and passkeys after. Remove the old sign-in page scripts with it (`app/scripts/brand-pages*.ts`, `build-brand-pages.ts`, and their test, which is left out of the run until then).
  - Result (2026-12-04): Better Auth 1.7.29 with emailed six-digit codes on the shared database; one cookie on the parent domain; the Access-era sign-in code and its secrets are gone. Google, Apple and passkeys are not built (the seam is in `worker/auth-instance.ts`). Not verified: real email delivery and real browsers across subdomains.
- [x] 2.2 People are accounts with ids everywhere a display name is stored today.
  - Result (2026-12-04): every person field in trip data is an account id, including bookings, refunds, item owners, inbound email, attachments and the follower record; display names are resolved on the server from the roster, and payloads carry the id beside each name. A member can be renamed, a removed member keeps their history, and an unmatched name from old data becomes a placeholder an owner can assign. A trip database converts itself on first open after the upgrade. `settings.travelers` is gone: the roster is the group, and group-size wording is count-aware. `app/scripts/people-guard.test.ts` fails if a name creeps back. Left: some client arithmetic (settle-up, prep, proposals) still matches display names within one payload; the expense and booking dialogs still send names, which the server accepts; plan files still refer to people by display name until phase 3; five blanked name columns are to be dropped once deployed trips have converted.
- [x] 2.3 `trip_members` with owner, traveler and follower, checked on every trip request. Followers get the family view and its hidden fields.
  - Result (2026-12-04): every trip request (API, files, content, manifest, pages) checks the signed-in account's row in `trip_members`; a member of one trip is refused at another trip's address and that trip's database is never opened (`worker/membership-isolation.test.ts`, `worker/trip-db/isolation.test.ts`).
- [x] 2.4 `account_grants` with `trips.create` and `platform.admin`; an admin page to grant and revoke.
  - Result (2026-12-04): grants `platform.admin` and `trips.create`; an admin page at the portal lists accounts and trips and grants or revokes (the last admin cannot be revoked).
- [x] 2.5 Portal: my trips, trips shared with me.
  - Result (2026-12-04): the portal at its own host lists "My trips" and "Shared with me" as cards in each trip's look, pending invitations with Accept, and "New trip" only for accounts with `trips.create` (a coming-soon page until phase 4). It is a separate small page in the same build, with no service worker. Inside a trip, a People page shows members by role, invitations, role changes and removals. Evidence: `docs/evidence/2-portal/`.
- [x] 2.6 Invitations by email, expiring in 7 days; no open sign-up.
  - Result (2026-12-04): invitation only: an account is created only for an invited email; links expire in 7 days and work once; owners invite any role, travelers invite followers. Browser journey: `e2e/invitations.spec.ts`.
- [x] 2.7 A per-email cap on sign-in code requests, and a "try again" message when the email service refuses a send.
  - Result (2026-12-04): 5 code requests per address per hour with an identical reply when capped; a refused send shows "couldn't send, try again".
