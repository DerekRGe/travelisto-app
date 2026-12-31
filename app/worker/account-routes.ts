/**
 * The account routes (roadmap 2.1, 2.3, 2.4, 2.6, 2.7). Three groups, registered in worker/index.ts:
 *
 *  - `registerSignInRoutes` (on every hostname, BEFORE the membership gate): `/api/auth/*` (Better Auth, an allow-list of
 *    four routes), `/api/dev/mail` (local development only), `/api/portal/trips`, `/api/invitations/:token/accept`.
 *  - `registerAdminAccountRoutes` (behind the platform-admin gate): `/api/admin/accounts` and its grants.
 *  - `registerMembershipRoutes` (a trip's own, AFTER the membership gate): invitations and members.
 *
 * Who may invite (architecture §5): an owner invites any role; a traveler invites followers; a follower invites nobody.
 * Errors name no address, token or trip the caller has no right to know about.
 */
import { assistantOf } from "../src/shared/assistants";
import { offersAssistantChoice } from "./switches";
import { z } from "zod";
import { LANGS, type Lang } from "../src/shared/api";
import {
  acceptInvitation,
  createInvitation,
  forgetRoster,
  grantsOf,
  GRANTS,
  hashEmail,
  listInvitations,
  membershipsOf,
  normalizeEmail,
  removeGrantSafely,
  removeMember,
  renameMember,
  revokeInvitation,
  setGrant,
  setMemberRole,
  TRIP_ROLES,
  type TripRole,
  hasGrant,
  type UserRow,
  ensureRoster,
  pendingInvitationByToken,
  INVITED_BY_OWNER,
  refusedByRule,
  undoFollowerInvitation,
  saveAccountLang,
  type Accepted,
} from "./accounts";
import { tripSettings } from "../src/shared/trip-settings";
import { identityOf } from "./auth";
import { ecbCurrencies } from "./fx";
import { addFile, discardFile, noteParam, readResourceFile, refuseFile } from "./resources";
import { DELETING_ERROR, tripWriteRefusal } from "./trip-life-guard";
import { fencedWrite } from "./trip-life";
import { filesOfTrip, hasFiles } from "./files";
import { tripDb } from "./trip-db/remote-d1";
import { inviteEmail } from "./email-layout";
import { ALLOWED_AUTH_ROUTES, authSecret, authText, createAuth, langOfRequest, originAllowed } from "./auth-instance";
import { devAllowed, isLocalHostname } from "./dev";
import type { App, Ctx, Env } from "./env";
import { BodyTooLarge, err, parse, readAtMost } from "./http";
import { log } from "./log";
import { capturedMail, clearCapturedMail, MailError, sendMail } from "./mail";
import { withinRateLimit } from "./ratelimit";
import { isGhost, nameOf } from "./people";
import { tripAdmin } from "./trip-db/remote-d1";
import { passportOnJoin } from "./trip-profile";
import { currentOrigin, currentTrip, tripData } from "./trip-context";
import { requirePlatformAdmin } from "./admin-trip-db";
import { adminTrips, galleryLookOf, helpUrlFor } from "./portal";
import { addGalleryTheme, canAddLooks, GALLERY_ADDS_PER_HOUR, listThemes, removeGalleryTheme } from "./themes";
import { notOnTripPage, signInPage } from "./sign-in-pages";
import { checkChallenge, turnstileSiteKey } from "./turnstile";
import { adminAddress, createTrip, retryAddress } from "./trip-create";
import { NAME_AT_MESSAGE, NAME_WITHOUT_AT } from "../src/shared/name-key";
import { addressStatus, parentDomain } from "./trip-address";
import { normalHostname } from "../src/shared/trip-record";

const noStore = { "cache-control": "no-store" } as const;

/** The answer for a write to a trip named by id that the target-trip fence refused (Q.2): 409 with the reason, or the same 404 as no trip. */
function refuseClosedTrip(c: Ctx, why: NonNullable<Awaited<ReturnType<typeof tripWriteRefusal>>>) {
  if (why === "not_found") return c.json({ error: "Not found" }, 404, noStore);
  if (why === "trip_archived") {
    log.reject("trip_archived");
    return c.json({ error: "This trip is archived: nothing can be added to it.", code: "trip_archived" }, 409, noStore);
  }
  log.reject("trip_deleting");
  return c.json({ error: DELETING_ERROR, code: "trip_deleting" }, 409, noStore);
}
const HOUR = 3_600_000;
/** An inviter may send this many invitations an hour, and one address may be sent this many an hour whoever asks. */
export const INVITE_LIMITS = { perInviter: 20, perRecipient: 3 } as const;

const displayName = z.string().trim().min(1, "name is required").max(60).regex(NAME_WITHOUT_AT, NAME_AT_MESSAGE);
/** A member's display name: what people see on their words and shares. No control characters and no angle brackets (it is shown in notifications and emails). */
const memberName = displayName.regex(/^[^\p{Cc}<>]+$/u, "a name has no control characters or < >");
const inviteBody = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .regex(/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i, "enter a valid email address"),
    role: z.enum(TRIP_ROLES).default("follower"),
    name: displayName,
    lang: z.enum(LANGS).optional(),
  })
  .strict();

/** The address a trip is reached at, for a link from another host (the portal's list): the request's scheme, plus the port only on this machine. */
export const tripUrl = (req: Request, hostname: string, path = "/") => {
  const u = new URL(req.url);
  const port = isLocalHostname(u.hostname) && u.port ? `:${u.port}` : "";
  return `${u.protocol}//${hostname}${port}${path}`;
};

async function signedInUser(c: Ctx): Promise<{ user: UserRow } | Response> {
  const id = await identityOf(c.env, c.req.raw);
  if (!id) {
    log.reject("no_identity");
    return c.json({ error: "Unauthorized" }, 401, noStore);
  }
  return { user: id.user };
}

// ---------- on every hostname, before the membership gate ----------
export function registerSignInRoutes(app: App) {
  // Better Auth. Only the four routes the sign-in page and the app use; every other route the library mounts is a 404.
  app.on(["GET", "POST"], "/auth/*", async (c) => {
    const url = new URL(c.req.url);
    const sub = url.pathname.slice("/api/auth".length) || "/";
    if (!ALLOWED_AUTH_ROUTES.some((r) => r.method === c.req.method && r.path === sub)) return c.json({ error: "Not found" }, 404, noStore);
    if (c.req.method === "POST" && !originAllowed(c.env, url, c.req.header("origin") ?? null)) return c.json({ error: "Invalid origin", code: "INVALID_ORIGIN" }, 403, noStore);
    const secret = authSecret(c.env, url);
    if (!secret) return c.json({ error: "Sign-in is not set up on this deployment", code: "AUTH_NOT_CONFIGURED" }, 503, noStore);
    // The sign-in check (worker/turnstile.ts), before the library runs: a refused request writes nothing (no limiter row, no cap row, no code).
    if (sub === "/email-otp/send-verification-otp" && turnstileSiteKey(c.env)) {
      const checked = await checkChallenge(c.env, c.req.raw);
      if (checked === "failed") {
        log.reject("challenge_failed");
        return c.json({ error: "The sign-in check failed. Try again.", code: "CHALLENGE_FAILED" }, 403, noStore);
      }
      if (checked === "unavailable") {
        log.reject("challenge_unavailable");
        return c.json({ error: "The sign-in check is unavailable. Try again in a moment.", code: "CHALLENGE_UNAVAILABLE" }, 503, noStore);
      }
    }
    const res = await createAuth(c.env, c.req.raw, secret).handler(c.req.raw);
    const out = new Response(res.body, res);
    out.headers.set("cache-control", "no-store");
    return out;
  });

  // The page a person who is signed out lands on: the Shell's "Sign in again" link (an /api address, so the service worker does not answer it from its cache).
  app.get("/sign-in", (c) => signInPage(c.req.raw, langOfRequest(c.req.raw), { helpHref: helpUrlFor(c.req.raw, c.env), siteKey: turnstileSiteKey(c.env) }));

  // Local development and the browser suite read the mail the Worker "sent" here. Nothing else does: 404 wherever worker/dev.ts says no.
  app.get("/dev/mail", (c) => {
    if (!devAllowed(c.env, new URL(c.req.url))) return c.json({ error: "Not found" }, 404, noStore);
    const to = c.req.query("to")?.trim().toLowerCase();
    return c.json({ mail: capturedMail().filter((m) => !to || m.to === to) }, 200, noStore);
  });
  app.delete("/dev/mail", (c) => {
    if (!devAllowed(c.env, new URL(c.req.url))) return c.json({ error: "Not found" }, 404, noStore);
    clearCapturedMail();
    return c.json({ ok: true }, 200, noStore);
  });

  // Creating a trip (roadmap 4.1, worker/trip-create.ts). Only on the portal's own host, and only for an account with the `trips.create` grant.
  const onPortalHost = (c: Ctx) => {
    const portal = c.env.PORTAL_HOST?.trim().toLowerCase();
    return Boolean(portal) && normalHostname(new URL(c.req.url).hostname) === portal;
  };
  const MAX_FORM_BYTES = 64 * 1024;
  app.post("/portal/trips", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!(await hasGrant(c.env, who.user.id, "trips.create"))) return c.json({ error: "Forbidden" }, 403, noStore);
    if (!onPortalHost(c)) return c.json({ error: "Not found" }, 404, noStore);
    if ((c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase() !== "application/json") return c.json({ error: "Content-Type must be application/json" }, 415, noStore);
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(await readAtMost(c.req.raw.body, MAX_FORM_BYTES)));
    } catch (e) {
      return c.json({ error: e instanceof BodyTooLarge ? "The form is too large" : "Invalid JSON body" }, e instanceof BodyTooLarge ? 413 : 400, noStore);
    }
    const r = await createTrip(c.env, who.user, body, { req: c.req.raw });
    if (r.ok) return c.json(r.trip, r.trip.existing ? 200 : 201, noStore);
    if (r.status === 429) c.header("Retry-After", "3600");
    return c.json({ error: r.code === "forbidden" ? "Forbidden" : "The trip was not created", code: r.code, ...(r.fields ? { fields: r.fields } : {}), ...(r.step ? { step: r.step } : {}) }, r.status, noStore);
  });

  // The language buttons in the portal's header (roadmap U.2): the person's language, kept on the account so it follows them into their trips.
  app.put("/portal/prefs", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    const [body, bad] = await parse(c, z.object({ lang: z.enum(LANGS) }).strict());
    if (bad) return bad;
    await saveAccountLang(c.env, who.user.id, body.lang);
    return c.json({ lang: body.lang }, 200, noStore);
  });

  // What the setup form needs to draw itself: the domain trips sit under and the gallery's looks.
  app.get("/portal/new-trip", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!(await hasGrant(c.env, who.user.id, "trips.create"))) return c.json({ error: "Forbidden" }, 403, noStore);
    if (!onPortalHost(c)) return c.json({ error: "Not found" }, 404, noStore);
    const looks = (await listThemes(c.env)).map((t) => galleryLookOf(t, who.user.id));
    return c.json({ parent: parentDomain(c.env), looks, rateCurrencies: await ecbCurrencies(), by_hand: assistantOf(c.env.ASSISTANT) === null, assistant_choice: await offersAssistantChoice(c.env, new URL(c.req.url)) }, 200, noStore);
  });

  // Save a look to the shared gallery (roadmap 4.2): an account with `trips.create` or `platform.admin`. A new entry each time, holding only the
  // look; the name is text one account types and every trip creator sees, so it is checked here and never logged.
  app.post("/portal/themes", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!(await canAddLooks(c.env, who.user.id))) {
      log.info("gallery.look_refused", { reason: "not_allowed" }, { outcome: "rejected" });
      return c.json({ error: "Forbidden" }, 403, noStore);
    }
    if (!(await withinRateLimit(c.env.DB, `gallery-add:${who.user.id}`, GALLERY_ADDS_PER_HOUR, Date.now(), HOUR))) {
      log.info("gallery.look_refused", { reason: "rate_limited" }, { outcome: "rejected" });
      c.header("Retry-After", "3600");
      return c.json({ error: "Too many looks saved this hour", code: "rate_limited" }, 429, noStore);
    }
    const [body, bad] = await parse(c, z.object({ name: z.unknown().optional(), theme: z.unknown().optional() }).strict());
    if (bad) return bad;
    const r = await addGalleryTheme(c.env, who.user.id, body);
    if (!r.ok) {
      log.info("gallery.look_refused", { reason: r.code }, { outcome: "rejected" });
      return c.json({ error: "The look was not saved", code: r.code, ...(r.fields ? { fields: r.fields } : {}) }, r.code === "too_many" ? 403 : 400, noStore);
    }
    log.info("gallery.look_added", {});
    return c.json(galleryLookOf(r.entry, who.user.id), 201, noStore);
  });

  // Is this address free? One of free, taken, reserved, invalid, and nothing about whoever holds a taken one.
  app.get("/portal/trips/address/:label", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!(await hasGrant(c.env, who.user.id, "trips.create"))) return c.json({ error: "Forbidden" }, 403, noStore);
    if (!onPortalHost(c)) return c.json({ error: "Not found" }, 404, noStore);
    if (!(await withinRateLimit(c.env.DB, `address-check:${who.user.id}`, 60))) {
      c.header("Retry-After", "60");
      return c.json({ error: "Too many checks. Try again in a minute." }, 429, noStore);
    }
    return c.json(await addressStatus(c.env, c.req.param("label")), 200, noStore);
  });

  // The owner of a trip whose address was not attached asks again (and, once it works, the invitations that were waiting go out).
  app.post("/portal/trips/:id/address", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!onPortalHost(c)) return c.json({ error: "Not found" }, 404, noStore);
    const r = await retryAddress(c.env, who.user, c.req.param("id"), { req: c.req.raw });
    return r.ok ? c.json(r.trip, 200, noStore) : c.json({ error: "Not found" }, 404, noStore);
  });

  // A file the setup form was given (roadmap 5.6), sent right after the trip is made: only by an owner of that trip, on the portal host, while
  // the trip may still be waiting for its address (so its own hostname cannot take it yet). Not an owner, or no such trip: the same 404.
  // The trip is named by id, so the archive guard (by hostname) does not see it: the target-trip fence does (Q.2, N3), before the write
  // and again after it, and a write that an archive or a delete overtook is undone and refused.
  app.post("/portal/trips/:id/resources", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    if (!onPortalHost(c)) return c.json({ error: "Not found" }, 404, noStore);
    const tripId = c.req.param("id");
    const owned = await c.env.DB.prepare("SELECT 1 FROM trip_members WHERE trip_id=? AND user_id=? AND role='owner' AND left_at IS NULL").bind(tripId, who.user.id).first();
    if (!owned) return c.json({ error: "Not found" }, 404, noStore);
    const shut = await tripWriteRefusal(c.env, tripId);
    if (shut) return refuseClosedTrip(c, shut);
    if (!hasFiles(c.env)) return c.json({ error: "File storage isn't set up yet" }, 503, noStore);
    if (!(await withinRateLimit(c.env.DB, `${who.user.id}:uploads`, 12))) {
      c.header("Retry-After", "60");
      return c.json({ error: "Too many uploads; try again in a minute" }, 429, noStore);
    }
    const note = noteParam(c.req.query("note"));
    if (note === "invalid") return c.json({ error: "note: 500 characters at most" }, 400, noStore);
    const file = await readResourceFile(c.req.raw, c.req.query("filename"));
    if ("code" in file) return refuseFile(c, file);
    const db = tripDb(c.env, tripId);
    const store = filesOfTrip(c.env, tripId);
    // Asked again after the body (which may have taken minutes) and after the write (worker/trip-life.ts, `fencedWrite`): a write an
    // archive or a delete overtook is undone, or, once the trip's data is being removed, removed with it.
    const added = await fencedWrite(c.env, tripId, () => addFile(db, store, { ...file, note, by: who.user.id }), { archivedAfter: "undo", undo: (a) => discardFile(db, store, a, false) });
    if (!added.ok) return refuseClosedTrip(c, added.why);
    log.info("trip.resource_added", { kind: "file" });
    return c.json(added.value.resource, 201, noStore);
  });

  // Accept an invitation: the signed-in account's own address must be the one invited. One neutral answer for an unusable token.
  app.post("/invitations/:token/accept", async (c) => {
    const who = await signedInUser(c);
    if (who instanceof Response) return who;
    const token = c.req.param("token");
    const r = await acceptFenced(c, (await pendingInvitationByToken(c.env, token))?.trip_id, () => acceptInvitation(c.env, token, who.user, currentTrip()?.id));
    if (r instanceof Response) return r;
    if (!r.ok) {
      log.info("auth.invitation", { action: "refused" }, { outcome: "rejected" });
      if (r.reason === "wrong_account") return c.json({ error: "This invitation is for a different account", code: "wrong_account" }, 403, noStore);
      if (r.reason === "name_taken") return c.json({ error: "That name is already taken on this trip. Ask for a new invitation.", code: "name_taken" }, 409, noStore);
      return c.json({ error: "This invitation can't be used", code: "invitation_unusable" }, 410, noStore);
    }
    forgetRoster();
    log.info("auth.invitation", { action: "accepted" });
    if (r.open) await passportOnJoin(c.env, r.tripId, r.displayName, who.user.id);
    const row = (await membershipsOf(c.env, who.user.id)).find((m) => m.trip_id === r.tripId);
    return c.json({ ok: true, role: r.role, name: r.displayName, hostname: row?.hostname ?? null, local: Boolean(row && isLocalHostname(row.hostname)) }, 200, noStore);
  });
}

const JOIN_DELETING_ERROR = "This trip is being deleted, so it can no longer be joined.";

/**
 * Accepting an invitation, fenced (Q.17 R-d), for both ways in (the link's token here, the portal's list in worker/portal.ts). A trip
 * whose delete is open, or whose data is being removed, cannot be joined: 409 `trip_deleting`, asked before the membership is written
 * (`tripId`, the invitation's trip, when it was found) and again after it. An archived trip can still be joined (its members read it),
 * but its database is not written: `open` is false, and the route skips the passport claim (`passportOnJoin`). A membership a delete
 * overtook between the two questions is removed by the delete's last stage with the trip's other memberships, and one written after
 * that stage cannot be: the stage removes the invitations in the same batch, so the acceptance finds none.
 */
export async function acceptFenced(c: Ctx, tripId: string | undefined, accept: () => Promise<Accepted>): Promise<Response | (Accepted & { open?: boolean })> {
  const state = async (id: string) => {
    const why = await tripWriteRefusal(c.env, id);
    return !why ? "open" : why === "trip_archived" ? "archived" : "deleting";
  };
  const refuse = () => {
    log.reject("trip_deleting");
    return c.json({ error: JOIN_DELETING_ERROR, code: "trip_deleting" }, 409, noStore);
  };
  if (tripId && (await state(tripId)) === "deleting") return refuse();
  const r = await accept();
  if (!r.ok) return r;
  const now = await state(r.tripId);
  if (now === "deleting") {
    forgetRoster();
    return refuse();
  }
  return { ...r, open: now === "open" };
}

// ---------- behind the platform-admin gate ----------
export function registerPortalGate(app: App) {
  app.use("/admin/*", requirePlatformAdmin);
}

export function registerAdminAccountRoutes(app: App) {
  /** Everyone with an account: id, email (admins only), grants and how many trips. */
  app.get("/admin/accounts", async (c) => {
    const [users, grants] = await Promise.all([
      c.env.DB.prepare('SELECT u.id AS id, u.email AS email, u.name AS name, (SELECT COUNT(*) FROM trip_members m WHERE m.user_id=u.id AND m.left_at IS NULL) AS trips FROM "user" u ORDER BY u."createdAt", u.id LIMIT 1000').all<{ id: string; email: string; name: string; trips: number }>(),
      c.env.DB.prepare('SELECT user_id, "grant" AS "grant", max_trips FROM account_grants ORDER BY "grant"').all<{ user_id: string; grant: string; max_trips: number | null }>(),
    ]);
    return c.json(
      {
        accounts: users.results.map((u) => ({ ...u, grants: grants.results.filter((g) => g.user_id === u.id).map((g) => ({ grant: g.grant, max_trips: g.max_trips })) })),
      },
      200,
      noStore,
    );
  });

  /** The operator's read-only list of trips (also the command line's `trips`): id, address, name, how many members, last backup. Nothing here changes a trip. */
  app.get("/admin/trips", async (c) => {
    const trips = await adminTrips(c.env);
    log.info("admin.db_call", { action: "trips", count: trips.length }, { outcome: "ok" });
    return c.json({ trips }, 200, noStore);
  });

  /**
   * A new trip waiting for its hostname (docs/hosting/trip-addresses.md). `check`: the engine asks the hostname for its proof, and the trip goes
   * live when it is right (the owner's retry does the same). `attached`: marks it attached WITHOUT the check, for when a Worker cannot
   * reach its own Custom Domain; the body must say `{"confirm": true}`, and the step is logged as forced with the admin's account id.
   */
  app.post("/admin/trips/:id/address/check", async (c) => {
    const r = await adminAddress(c.env, c.req.param("id")!, { req: c.req.raw });
    return r.ok ? c.json(r.trip, 200, noStore) : c.json({ error: "Not found" }, 404, noStore);
  });
  app.post("/admin/trips/:id/address/attached", async (c) => {
    const [, bad] = await parse(c, z.object({ confirm: z.literal(true) }).strict());
    if (bad) return bad;
    const adminId = c.get("userId");
    if (!adminId) return err(c, 403, "Marking an address attached needs a signed-in platform admin");
    const r = await adminAddress(c.env, c.req.param("id")!, { req: c.req.raw }, adminId);
    return r.ok ? c.json(r.trip, 200, noStore) : c.json({ error: "Not found" }, 404, noStore);
  });

  /** The gallery as the operator sees it: who saved each look, so one can be removed. A removed look leaves trips that were given a copy of it untouched. */
  app.get("/admin/themes", async (c) => {
    const { results } = await c.env.DB.prepare('SELECT t.id AS id, t.name AS name, t.created_by AS created_by, u.email AS email FROM themes t LEFT JOIN "user" u ON u.id=t.created_by ORDER BY t.created_at, t.id').all<{ id: string; name: string; created_by: string | null; email: string | null }>();
    return c.json({ looks: results.map((r) => ({ id: r.id, name: r.name, builtIn: r.created_by === null, saved_by: r.created_by === null ? null : (r.email ?? r.created_by) })) }, 200, noStore);
  });

  app.delete("/admin/themes/:id", async (c) => {
    const r = await removeGalleryTheme(c.env, c.req.param("id")!);
    if (r === "not_found") return c.json({ error: "Not found" }, 404, noStore);
    if (r === "built_in") return err(c, 409, "A built-in look cannot be removed");
    log.info("gallery.look_removed", {});
    return c.json({ ok: true }, 200, noStore);
  });

  const known = (c: Ctx) => c.env.DB.prepare('SELECT id FROM "user" WHERE id=?').bind(c.req.param("userId")).first<{ id: string }>();

  app.get("/admin/accounts/:userId/grants", async (c) => {
    if (!(await known(c))) return c.json({ error: "Not found" }, 404, noStore);
    return c.json({ grants: await grantsOf(c.env, c.req.param("userId")!) }, 200, noStore);
  });

  app.put("/admin/accounts/:userId/grants", async (c) => {
    const [body, bad] = await parse(c, z.object({ grant: z.enum(GRANTS), max_trips: z.number().int().min(1).max(1000).nullable().optional() }).strict());
    if (bad) return bad;
    const userId = c.req.param("userId")!;
    if (!(await known(c))) return c.json({ error: "Not found" }, 404, noStore);
    await setGrant(c.env, userId, body.grant, c.get("userId") || null, body.max_trips ?? null);
    log.info("auth.grant", { action: "granted", grant: body.grant });
    return c.json({ grants: await grantsOf(c.env, userId) }, 200, noStore);
  });

  app.delete("/admin/accounts/:userId/grants", async (c) => {
    const raw = c.req.query("grant") ?? ((await c.req.json().catch(() => ({}))) as { grant?: string }).grant;
    const grant = GRANTS.find((g) => g === raw);
    if (!grant) return err(c, 400, "grant: one of " + GRANTS.join(", "));
    const userId = c.req.param("userId")!;
    const r = await removeGrantSafely(c.env, userId, grant);
    if (r === "not_found") return c.json({ error: "Not found" }, 404, noStore);
    if (r === "last_admin") return err(c, 409, "That is the last platform admin: grant it to someone else first");
    log.info("auth.grant", { action: "revoked", grant });
    return c.json({ grants: await grantsOf(c.env, userId) }, 200, noStore);
  });
}

/**
 * After a follower is removed (by an owner, or a platform admin: worker/admin-people.ts): the follower list the app shows mirrors who
 * was added through it, so take the person off it too, and it never lists someone who can no longer get in. Best effort.
 */
export async function removeFollowerListing(data: D1Database, env: Pick<Env, "DB">, userId: string): Promise<void> {
  const u = await env.DB.prepare('SELECT email FROM "user" WHERE id=?').bind(userId).first<{ email: string }>();
  await data.prepare("DELETE FROM family_members WHERE user_id=? OR invitee_email=?").bind(userId, u?.email ?? "").run().catch(() => {});
}

// ---------- a trip's own, after the membership gate ----------
const isOwner = (c: Ctx) => c.get("tripRole") === "owner";

export function registerMembershipRoutes(app: App) {
  app.get("/trip/members", async (c) => {
    const roster = await ensureRoster(c.env);
    const owner = isOwner(c);
    return c.json(
      { members: roster.members.map((m) => ({ user_id: m.userId, name: m.name, role: m.role, added_by: m.addedBy, ...(owner ? { email: m.email } : {}) })) },
      200,
      noStore,
    );
  });

  // Change a member's role (an owner), and/or their display name (the member themself, or an owner). Trip data stores account ids, so a
  // rename is one row: every later answer shows the new name, and the words people wrote keep the name they were written under.
  app.patch("/trip/members/:userId", async (c) => {
    const [body, bad] = await parse(c, z.object({ role: z.enum(TRIP_ROLES).optional(), display_name: memberName.optional() }).strict().refine((b) => b.role !== undefined || b.display_name !== undefined, "role or display_name"));
    if (bad) return bad;
    const userId = c.req.param("userId")!;
    const tripId = currentTrip()!.id;
    if (body.role !== undefined && !isOwner(c)) return err(c, 403, "Only an owner can change a member's role");
    if (body.display_name !== undefined && !isOwner(c) && userId !== c.get("userId")) return err(c, 403, "Only that member or an owner can change a name");
    if (body.display_name !== undefined) {
      const r = await renameMember(c.env, tripId, userId, body.display_name);
      if (r === "not_found") return err(c, 404, "Not found");
      if (r === "name_taken") return err(c, 409, "That name is already taken on this trip");
      forgetRoster();
      log.info("auth.member", { action: "renamed" });
    }
    if (body.role !== undefined) {
      const r = await setMemberRole(c.env, tripId, userId, body.role);
      if (r === "not_found") return err(c, 404, "Not found");
      if (r === "last_owner") return err(c, 409, "A trip needs at least one owner");
      forgetRoster();
      log.info("auth.member", { action: "role_changed" });
    }
    return c.json({ ok: true });
  });

  app.delete("/trip/members/:userId", async (c) => {
    if (!isOwner(c)) return err(c, 403, "Only an owner can remove a member");
    const userId = c.req.param("userId")!;
    const member = (await ensureRoster(c.env)).byUser.get(userId);
    const r = await removeMember(c.env, currentTrip()!.id, userId);
    if (r === "not_found") return err(c, 404, "Not found");
    if (r === "last_owner") return err(c, 409, "A trip needs at least one owner");
    forgetRoster();
    if (member?.role === "follower") await removeFollowerListing(tripData(), c.env, userId);
    log.info("auth.member", { action: "removed" });
    return c.json({ ok: true });
  });

  // People the conversion to ids could not match to a member (a name from before accounts, or someone removed before they were kept): they
  // show under the name they had. An owner folds each into the member it really is, once, and every row that named it names the member.
  app.get("/trip/placeholders", async (c) => {
    if (!isOwner(c)) return err(c, 403, "Only an owner can see these");
    const ids = await tripAdmin(c.env, currentTrip()!.id).placeholders();
    return c.json({ placeholders: ids.map((id) => ({ id, name: nameOf(id) })) }, 200, noStore);
  });

  app.post("/trip/members/:userId/claim", async (c) => {
    if (!isOwner(c)) return err(c, 403, "Only an owner can do this");
    const [body, bad] = await parse(c, z.object({ placeholder: z.string().min(1).max(200) }).strict());
    if (bad) return bad;
    const userId = c.req.param("userId")!;
    if (!isGhost(body.placeholder)) return err(c, 400, "placeholder: not a placeholder person");
    if (!(await ensureRoster(c.env)).people.has(userId)) return err(c, 404, "Not found");
    const report = await tripAdmin(c.env, currentTrip()!.id).reassignPerson(body.placeholder, userId);
    log.info("auth.member", { action: "claimed" });
    return c.json({ ok: true, changed: Object.values(report.changed).reduce((a, b) => a + b, 0) }, 200, noStore);
  });

  app.get("/trip/invitations", async (c) => c.json({ invitations: await listInvitations(c.env, currentTrip()!.id) }, 200, noStore));

  app.post("/trip/invitations", async (c) => {
    const [body, bad] = await parse(c, inviteBody);
    if (bad) return bad;
    // A follower a traveler adds goes through the follower list, where another traveler approves them (worker/family.ts). This route only
    // sends such an invitation again: to someone approved, or one that is already waiting. It is never the way round the approval.
    const needsApproval = body.role === "follower" && !isOwner(c) && tripSettings().followerApproval !== "none";
    const approved = async () => !!(await tripData().prepare("SELECT 1 AS ok FROM family_members WHERE invitee_email=? AND status='active'").bind(body.email).first());
    const again = needsApproval ? ((await approved()) ? { still: approved } : { onlyAgain: true }) : {};
    const r = await sendInvitation(c, { email: body.email, role: body.role, name: body.name, lang: body.lang ?? "en", ...again });
    return r;
  });

  app.delete("/trip/invitations/:id", async (c) => {
    const tripId = currentTrip()!.id;
    const id = c.req.param("id")!;
    if (!isOwner(c)) {
      const row = await c.env.DB.prepare("SELECT invited_by FROM invitations WHERE id=? AND trip_id=?").bind(id, tripId).first<{ invited_by: string | null }>();
      if (!row || row.invited_by !== c.get("userId")) return err(c, 403, "Only an owner, or whoever sent it, can withdraw an invitation");
    }
    if (!(await revokeInvitation(c.env, tripId, id))) return err(c, 404, "Not found");
    log.info("auth.invitation", { action: "revoked" });
    return c.json({ ok: true });
  });
}

export interface InviteRequest {
  email: string;
  role: TripRole;
  name: string;
  lang: Lang;
  /** Email the link (default). The follower flow's "show me the invite again" asks for the link only. */
  send?: boolean;
  /** Who the invitation is from, when that is not the caller: a second traveler's approval invites on behalf of whoever added the person. */
  by?: { userId: string; name: string };
  /** Only in place of a follower's invitation that is waiting now (`InvitationRule`). */
  onlyAgain?: boolean;
  /** Asked once the link exists and before it is sent: does what allowed it still hold? If not, the link is ended (the approval is in the trip's own database, so it cannot be in the same transaction). */
  still?: () => Promise<boolean>;
}
export type Issued =
  | { ok: true; id: string; link: string; expires_at: string; email: string; role: TripRole; name: string; emailed: boolean }
  | { ok: false; status: 403 | 409 | 429; error: string; already_member?: boolean };

/**
 * Create the invitation and, unless told not to, email its link. Used by the invitations route and by the follower flow
 * (worker/family.ts). The inviter must be allowed to invite this role; rate limits apply per inviter and per recipient. A newer
 * invitation to the same address replaces the older one. When the email cannot be sent the invitation still exists and
 * `emailed` is false: a failed send is never reported as success.
 */
export async function issueInvitation(c: Ctx, req: InviteRequest): Promise<Issued> {
  const trip = currentTrip()!;
  const origin = currentOrigin() ?? `https://${trip.hostname}`;
  const inviter = { inviterId: c.get("userId"), inviterName: c.get("user"), inviterIsOwner: isOwner(c) };
  return issueInvitationFor(c.env, new URL(c.req.url), { tripId: trip.id, tripName: trip.settings.name, origin, ...inviter }, req);
}

const RULE_REFUSALS = {
  owner_invited: { ok: false, status: 409, error: INVITED_BY_OWNER },
  not_waiting: { ok: false, status: 403, error: "Another traveler has to approve a follower first. Add them to the follower list." },
} as const satisfies Record<string, Issued>;

/** Who sends an invitation, to which trip, and where its link points: what `issueInvitationFor` needs besides the request. */
export interface InviteScope {
  tripId: string;
  tripName: string;
  /** The trip's address with its scheme (and the port on this machine): the link is `<origin>/invite/<token>`. */
  origin: string;
  inviterId: string;
  inviterName: string;
  inviterIsOwner: boolean;
}

/**
 * The invitation itself, with no request or trip in scope: the invitations route runs it for the current trip, and creating a trip
 * (worker/trip-create.ts) runs it for the trip it has just made. The same rules, limits, email and expiry either way.
 */
export async function issueInvitationFor(env: Env, mailUrl: URL, scope: InviteScope, req: InviteRequest): Promise<Issued> {
  if (req.role !== "follower" && !scope.inviterIsOwner) return { ok: false, status: 403, error: "Only an owner can invite a traveler or another owner" };
  const t = Date.now();
  // Refused before it counts against anyone's limit; the same rule holds again in the write itself (`createInvitation`).
  const rule = { keepOwners: !scope.inviterIsOwner, onlyAgain: req.onlyAgain };
  const refused = await refusedByRule(env, scope.tripId, req.email, rule, t);
  if (refused) return RULE_REFUSALS[refused];
  const byOk = await withinRateLimit(env.DB, `invite:by:${scope.inviterId}`, INVITE_LIMITS.perInviter, t, HOUR);
  const toOk = await withinRateLimit(env.DB, `invite:to:${await hashEmail(req.email)}`, INVITE_LIMITS.perRecipient, t, HOUR);
  if (!byOk || !toOk) return { ok: false, status: 429, error: "Too many invitations. Try again later." };
  const by = req.by ?? { userId: scope.inviterId, name: scope.inviterName };
  const made = await createInvitation(env, { tripId: scope.tripId, email: req.email, role: req.role, displayName: req.name, invitedBy: by.userId }, t, rule);
  if (!made.ok && (made.reason === "owner_invited" || made.reason === "not_waiting")) return RULE_REFUSALS[made.reason];
  // An approval that cannot be read counts as ended: the link never outlives the doubt.
  if (made.ok && req.still && !(await req.still().catch((e) => (log.warn("db.read_degraded", { part: "followers" }, { err: e }), false)))) {
    await undoFollowerInvitation(env, scope.tripId, made.id);
    return { ok: false, status: 409, error: "It changed while you were looking. Reload and try again." };
  }
  if (!made.ok) return { ok: false, status: 409, error: made.reason === "already_member" ? "That person is already on the trip" : "That name is already taken on this trip", already_member: made.reason === "already_member" };
  const link = `${scope.origin}/invite/${made.token}`;
  const result = { id: made.id, link, expires_at: made.expiresAt, email: normalizeEmail(req.email), role: req.role, name: req.name };
  let emailed = false;
  if (req.send !== false) {
    const lang = req.lang;
    const text = authText(lang);
    try {
      await sendMail(env, mailUrl, {
        to: result.email,
        ...inviteEmail(lang, { by: by.name, trip: scope.tripName, role: text.roles[req.role], link, expiresAt: made.expiresAt }),
      });
      emailed = true;
    } catch (e) {
      log.warn("auth.send_failed", { kind: "invitation", ...(e instanceof MailError && e.status ? { status: e.status } : {}) });
    }
  }
  log.info("auth.invitation", { action: "sent" });
  return { ok: true, ...result, emailed };
}

/** The invitations route's answer: 200, or 502 with the link when the email could not be sent, never success for a failed send. */
export async function sendInvitation(c: Ctx, req: InviteRequest): Promise<Response> {
  const r = await issueInvitation(c, req);
  if (!r.ok) {
    if (r.status === 429) c.header("Retry-After", "3600");
    return err(c, r.status, r.error);
  }
  if (!r.emailed) return c.json({ error: "Couldn't send the invitation email. Try again.", code: "send_failed", ...r }, 502, noStore);
  return c.json(r, 200, noStore);
}

// ---------- pages, called from worker/index.ts ----------
export { notOnTripPage, signInPage };
