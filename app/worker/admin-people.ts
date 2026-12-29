/**
 * The admin section's People routes (roadmap U.5b), under /api/admin/, behind the platform-admin gate. Registered with the other admin
 * trip routes (worker/admin-trips.ts) on the portal host and every trip host.
 *
 *   GET    /admin/people                              every account: grants, on or off, and each trip it is on with its role
 *   PATCH  /admin/trips/:tripId/members/:userId       change a member's role                      (as an owner's PATCH /trip/members)
 *   DELETE /admin/trips/:tripId/members/:userId       remove a member, softly: `left_at` is set   (as an owner's DELETE /trip/members)
 *   POST   /admin/trips/:tripId/invitations           invite an address to a trip, any role       (as an owner's POST /trip/invitations)
 *   POST   /admin/accounts/:userId/off | /on          turn an account off (no sign-in, its sessions end; its rows stay) or on again
 *
 * The rules are the people routes' own functions (worker/accounts.ts), each one statement or one batch, so two requests at once cannot
 * both pass a guard: a trip always keeps an owner whose account is on, and the service always keeps a platform admin whose account is on.
 * Every change is recorded with who made it (worker/admin-trips.ts `recordAdminChange`): ids only, never a name or an address.
 */
import { z } from "zod";
import { NAME_AT_MESSAGE, NAME_WITHOUT_AT } from "../src/shared/name-key";
import { LANGS } from "../src/shared/api";
import type { AdminPeople } from "../src/shared/portal";
import { removeMember, setMemberRole, TRIP_ROLES, turnAccountOff, turnAccountOn } from "./accounts";
import { issueInvitationFor, removeFollowerListing, tripUrl } from "./account-routes";
import { knownTrip } from "./admin-trip-db";
import { actorOf, recordAdminChange } from "./admin-trips";
import type { App } from "./env";
import { err, parse } from "./http";
import { tripDb } from "./trip-db/remote-d1";

const noStore = { "cache-control": "no-store" } as const;

const inviteBody = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .regex(/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i, "enter a valid email address"),
    role: z.enum(TRIP_ROLES),
    name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}<>]+$/u, "a name has no control characters or < >").regex(NAME_WITHOUT_AT, NAME_AT_MESSAGE),
    lang: z.enum(LANGS).optional(),
  })
  .strict();

/** A trip's name from its settings JSON, without trusting the row to still parse. */
const nameOf = (id: string, settings: string): string => {
  try {
    const n = (JSON.parse(settings) as { name?: unknown }).name;
    return typeof n === "string" && n ? n : id;
  } catch {
    return id;
  }
};

export function registerAdminPeopleRoutes(app: App) {
  app.get("/admin/people", async (c) => {
    const [users, grants, members, off, trips] = await Promise.all([
      c.env.DB.prepare('SELECT id, email, name FROM "user" ORDER BY "createdAt", id LIMIT 1000').all<{ id: string; email: string; name: string }>(),
      c.env.DB.prepare('SELECT user_id, "grant" AS "grant", max_trips FROM account_grants ORDER BY "grant"').all<{ user_id: string; grant: "trips.create" | "platform.admin"; max_trips: number | null }>(),
      c.env.DB.prepare("SELECT m.user_id AS user_id, m.trip_id AS trip_id, m.role AS role FROM trip_members m WHERE m.left_at IS NULL ORDER BY m.created_at").all<{ user_id: string; trip_id: string; role: "owner" | "traveler" | "follower" }>(),
      c.env.DB.prepare("SELECT user_id FROM account_disabled").all<{ user_id: string }>(),
      c.env.DB.prepare("SELECT id, settings FROM trips ORDER BY created_at, id").all<{ id: string; settings: string }>(),
    ]);
    const tripName = new Map(trips.results.map((t) => [t.id, nameOf(t.id, t.settings)]));
    const offSet = new Set(off.results.map((r) => r.user_id));
    const body: AdminPeople = {
      accounts: users.results.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        off: offSet.has(u.id),
        grants: grants.results.filter((g) => g.user_id === u.id).map((g) => ({ grant: g.grant, max_trips: g.max_trips })),
        trips: members.results.filter((m) => m.user_id === u.id).map((m) => ({ trip_id: m.trip_id, trip_name: tripName.get(m.trip_id) ?? m.trip_id, role: m.role })),
      })),
      trips: trips.results.map((t) => ({ id: t.id, name: tripName.get(t.id) ?? t.id })),
    };
    return c.json(body, 200, noStore);
  });

  app.patch("/admin/trips/:tripId/members/:userId", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const [body, bad] = await parse(c, z.object({ role: z.enum(TRIP_ROLES) }).strict());
    if (bad) return bad;
    const userId = c.req.param("userId")!;
    const r = await setMemberRole(c.env, t.id, userId, body.role);
    if (r === "not_found") return err(c, 404, "Not found");
    if (r === "last_owner") return c.json({ error: "A trip needs at least one owner whose account is on", code: "last_owner" }, 409, noStore);
    await recordAdminChange(c.env, actorOf(c), "member_role", { trip: t.id, target: userId });
    return c.json({ ok: true }, 200, noStore);
  });

  app.delete("/admin/trips/:tripId/members/:userId", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const userId = c.req.param("userId")!;
    const was = await c.env.DB.prepare("SELECT role FROM trip_members WHERE trip_id=? AND user_id=? AND left_at IS NULL").bind(t.id, userId).first<{ role: string }>();
    const r = await removeMember(c.env, t.id, userId);
    if (r === "not_found") return err(c, 404, "Not found");
    if (r === "last_owner") return c.json({ error: "A trip needs at least one owner whose account is on", code: "last_owner" }, 409, noStore);
    if (was?.role === "follower") await removeFollowerListing(tripDb(c.env, t.id), c.env, userId);
    await recordAdminChange(c.env, actorOf(c), "member_removed", { trip: t.id, target: userId });
    return c.json({ ok: true }, 200, noStore);
  });

  app.post("/admin/trips/:tripId/invitations", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const [body, bad] = await parse(c, inviteBody);
    if (bad) return bad;
    const adminId = c.get("userId");
    if (!adminId) return err(c, 403, "Inviting needs a signed-in platform admin");
    const row = await c.env.DB.prepare("SELECT hostname, settings FROM trips WHERE id=?").bind(t.id).first<{ hostname: string; settings: string }>();
    const admin = await c.env.DB.prepare('SELECT name FROM "user" WHERE id=?').bind(adminId).first<{ name: string }>();
    if (!row) return err(c, 404, "Not found");
    const r = await issueInvitationFor(
      c.env,
      new URL(c.req.url),
      { tripId: t.id, tripName: nameOf(t.id, row.settings), origin: tripUrl(c.req.raw, row.hostname, "").replace(/\/$/, ""), inviterId: adminId, inviterName: admin?.name ?? "", inviterIsOwner: true },
      { email: body.email, role: body.role, name: body.name, lang: body.lang ?? "en" },
    );
    if (!r.ok) {
      if (r.status === 429) c.header("Retry-After", "3600");
      return c.json({ error: r.error, ...(r.already_member ? { code: "already_member" } : {}) }, r.status, noStore);
    }
    await recordAdminChange(c.env, actorOf(c), "member_invited", { trip: t.id });
    const answer = { id: r.id, email: r.email, role: r.role, name: r.name, expires_at: r.expires_at, emailed: r.emailed };
    return c.json(answer, r.emailed ? 200 : 502, noStore);
  });

  app.post("/admin/accounts/:userId/off", async (c) => {
    const userId = c.req.param("userId")!;
    const r = await turnAccountOff(c.env, userId, actorOf(c));
    if (r === "not_found") return err(c, 404, "Not found");
    if (r === "last_admin") return c.json({ error: "That is the last platform admin whose account is on", code: "last_admin" }, 409, noStore);
    if (r === "last_owner") return c.json({ error: "That account is the last owner of a trip: make someone else an owner first", code: "last_owner" }, 409, noStore);
    if (r === "ok") await recordAdminChange(c.env, actorOf(c), "account_off", { target: userId });
    return c.json({ ok: true, off: true }, 200, noStore);
  });

  app.post("/admin/accounts/:userId/on", async (c) => {
    const userId = c.req.param("userId")!;
    const r = await turnAccountOn(c.env, userId);
    if (r === "not_found") return err(c, 404, "Not found");
    if (r === "ok") await recordAdminChange(c.env, actorOf(c), "account_on", { target: userId });
    return c.json({ ok: true, off: false }, 200, noStore);
  });
}
