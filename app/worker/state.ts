/** The signed-in person, their settings, the people-layer snapshot and the travelers' private plan. */
import { z } from "zod";
import { type Approval, type Attachment, type BacklogItem, type Comment, type Lang, LANGS, type Me, type PeopleState, type Vote } from "../src/shared/api";
import { planFile } from "./plan/published";
import { ATTACHMENT_COLS } from "./attachments";
import { isAdmin, parseUsers } from "./auth";
import { all, attachmentOut, bookingOut, checklistOut, emailOut, expenseOut, now, quoteOut, refundOut, type Row } from "./db";
import type { App } from "./env";
import { latestFx } from "./fx";
import { err, lang, parse } from "./http";
import { prepState } from "./prep";
import { spendPromptState } from "./spend-prompts";
import { checkinState } from "./presence";
import { ownerState } from "./owners";
import { partyState } from "./booking-parties";
import { exploreAddedState } from "./plan/explore-added";
import { photoUploadState } from "./plan/photo-uploads";
import { log } from "./log";
import { stopOrderState, stopOutcomeState } from "./stops";
import { stopEditState } from "./stop-edits";
import { availabilityState } from "./availability";
import { photoRequestState } from "./photo-requests";
import { isPreview } from "./preview";
import { isReadOnlyTrip } from "./trip-life-guard";
import { triageStatus } from "./triage";
import { approvalRows, proposalRecords } from "./proposals";
import { settleByEmail } from "./follower-records";
import { namedRows, peopleMap } from "./people";
import { readGroupRules } from "./group-rules";
import { currentTrip, currentTripId, tripData } from "./trip-context";
import { tripUrl } from "./account-routes";
import { accountLang } from "./accounts";
import { tripSwitchStates } from "./switches";

export function registerStateRoutes(app: App) {
  // ---------- routes ----------
  app.get("/me", async (c) => {
    // Deliberately fails open (no saved language): the language is a convenience, and /api/me is the
    // identity check the app trusts, so a prefs read must never make a signed-in person look offline.
    // A follower's language, chosen before they had an account, is on their follower record until they join: the first request settles it into their preferences (worker/follower-records.ts).
    if (c.get("role") === "family") await settleByEmail(c.get("email")).catch(() => {});
    const pref = await tripData().prepare("SELECT lang FROM user_prefs WHERE user_id=?")
      .bind(c.get("userId"))
      .first<{ lang: Lang }>()
      .catch(() => null);
    const welcome = await tripData().prepare("SELECT 1 AS n FROM user_seen WHERE user_id=? AND what='family-welcome'").bind(c.get("userId")).first().catch(() => null);
    const rules = await readGroupRules(tripData());
    const me: Me = {
      id: c.get("userId"),
      name: c.get("user"),
      email: c.get("email"),
      role: c.get("role"),
      travelers: Object.values(parseUsers(c.env)),
      ...(c.get("role") === "family" ? { added_by: c.get("addedBy") } : {}),
      ...(isAdmin(c) ? { admin: true } : {}),
      // The trip's own choice wins; else the one made on the account (the portal's language buttons).
      lang: pref?.lang ?? (await accountLang(c.env, c.get("userId")).catch(() => null)),
      ...(welcome ? { welcome_seen: true } : {}),
      ...(isPreview(c.env) ? { preview: true } : {}),
      // An archived trip (roadmap U.5c): the app shows it read-only, as for a preview (worker/trip-life-guard.ts refuses the writes).
      ...(isReadOnlyTrip(currentTrip()) ? { archived: true } : {}),
      group_rules: rules,
      // The way back to every trip (roadmap U.3): the portal's address from the engine's setting, never a written-in host. Left out when none is set.
      ...(c.env.PORTAL_HOST?.trim() ? { portal_url: tripUrl(c.req.raw, c.env.PORTAL_HOST.trim()) } : {}),
      // Feature switches (roadmap O.11): the release, this trip's early ones and the local preview, decided here; read with useSwitch.
      switches: await tripSwitchStates(c.env, new URL(c.req.url), currentTripId()),
    };
    return c.json(me);
  });

  /** Saves the person's own settings (family members too). */
  app.put("/me/prefs", async (c) => {
    const [body, bad] = await parse(c, z.object({ lang: lang.optional(), welcome_seen: z.literal(true).optional() }).strict().refine((b) => b.lang || b.welcome_seen, "nothing to save"));
    if (bad) return bad;
    if (body.lang)
      await tripData().prepare("INSERT INTO user_prefs (user_id,lang,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET lang=excluded.lang, updated_at=excluded.updated_at")
        .bind(c.get("userId"), body.lang, now())
        .run();
    // The family welcome, remembered for the person on every device.
    if (body.welcome_seen) await tripData().prepare("INSERT OR IGNORE INTO user_seen (user_id,what,seen_at) VALUES (?,'family-welcome',?)").bind(c.get("userId"), now()).run();
    return c.json({ ...(body.lang ? { lang: body.lang } : {}), ...(body.welcome_seen ? { welcome_seen: true } : {}) });
  });

  app.get("/state", async (c) => {
    const db = tripData();
    // The thirteen plain reads go to the trip's database as ONE call (a batch is one round trip to its Durable Object, one
    // transaction: the lists are from the same moment), instead of thirteen.
    const [[backlog, votes, comments, approvals, bookings, closedBookings, refunds, quotes, checklist, expenses, emails, attachments, published], triage] = await Promise.all([
      db
        .batch([
          db.prepare("SELECT * FROM backlog ORDER BY created_at DESC"),
          db.prepare("SELECT * FROM votes"),
          db.prepare("SELECT * FROM comments ORDER BY created_at ASC"),
          db.prepare("SELECT * FROM approvals"),
          // Active here; closed ones separately below, so nothing that lists "what's booked" has to filter them.
          db.prepare("SELECT * FROM booking_reports WHERE status='active' ORDER BY created_at DESC"),
          // Cancelled and replaced bookings keep their payment (src/shared/payments.ts). /api/state is travelers only (auth.ts).
          db.prepare("SELECT * FROM booking_reports WHERE status<>'active' AND cost IS NOT NULL ORDER BY created_at DESC"),
          db.prepare("SELECT * FROM booking_refunds ORDER BY created_at ASC"),
          db.prepare("SELECT * FROM price_quotes ORDER BY created_at DESC"),
          db.prepare("SELECT * FROM checklist"),
          db.prepare("SELECT * FROM expenses ORDER BY date DESC, created_at DESC"),
          // The email body never goes to the browser: only triage reads it.
          db.prepare("SELECT id,user_id,subject,attachments,received_at,synced_at,result,target_id,finished_by_hand FROM inbound_emails ORDER BY received_at DESC"),
          db.prepare(ATTACHMENT_COLS + " ORDER BY created_at DESC"),
          // When the current plan version was published: an open page with an older copy reads the plan again (src/lib/content.ts).
          db.prepare("SELECT published_at FROM plan_versions ORDER BY version DESC LIMIT 1"),
        ])
        .then((rs) => rs.map((r) => r.results) as [BacklogItem[], Vote[], Comment[], Approval[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], { published_at: string }[]]),
      triageStatus(c.env),
    ]);
    const [fx_latest, prep, prompts, stops, orders, checkins, owners] = await Promise.all([latestFx(db), prepState(db, c.get("userId")), spendPromptState(db, c.get("userId")), stopOutcomeState(db), stopOrderState(db), checkinState(db), ownerState(db)]);
    const [edits, group_rules, hours, parties, photoRequests] = await Promise.all([stopEditState(db), readGroupRules(db), availabilityState(db), partyState(db), photoRequestState(db)]);
    // Options added by hand that no publish holds yet, and those still waiting for their details: shown in Explore at once
    // (worker/plan/explore-added.ts). It reads the publish time in the same snapshot, and that is the one served: a publish between
    // the batch above and this read would otherwise pair the old time with the new list. Fails soft ahead of migration 0099.
    const added = await exploreAddedState(db).catch(() => null);
    // Place photos travelers uploaded that no publish holds yet: shown at once (worker/plan/photo-uploads.ts).
    const uploads = await photoUploadState(db).catch((e) => (log.warn("db.read_degraded", { part: "photo_uploads" }, { err: e }), { photo_uploads: [] }));
    const state: PeopleState = {
      me: { id: c.get("userId"), name: c.get("user"), email: c.get("email"), role: c.get("role"), travelers: Object.values(parseUsers(c.env)) },
      people: peopleMap(),
      backlog: namedRows(backlog as unknown as Record<string, unknown>[], { created_by_id: "created_by" }) as unknown as BacklogItem[],
      votes: namedRows(votes as unknown as Record<string, unknown>[], { user_id: "user" }) as unknown as Vote[],
      comments: namedRows(comments as unknown as Record<string, unknown>[], { user_id: "user" }) as unknown as Comment[],
      approvals: namedRows(approvals as unknown as Record<string, unknown>[], { user_id: "user" }) as unknown as Approval[],
      bookings: bookings.map(bookingOut),
      closed_bookings: closedBookings.map(bookingOut),
      refunds: refunds.map(refundOut),
      quotes: quotes.map(quoteOut),
      checklist: checklist.map(checklistOut),
      ...prep,
      expenses: expenses.map(expenseOut),
      ...prompts,
      ...stops,
      ...orders,
      ...checkins,
      ...owners,
      ...parties,
      explore_added: added?.explore_added ?? [],
      ...uploads,
      ...edits,
      ...hours,
      ...photoRequests,
      proposals: await proposalRecords(db).catch(() => []), // fails soft ahead of migration 0034
      group_rules,
      emails: emails.map(emailOut),
      attachments: attachments.map(attachmentOut),
      triage,
      plan_published_at: added ? added.plan_published_at : (published[0]?.published_at ?? null),
      fx_latest,
    };
    return c.json(state);
  });

  // ---------- the travelers' part of the plan (src/shared/plan-split.ts) ----------
  // private.json ships with the static assets but the asset gate never serves it; only this route
  // does, and userAuth has already refused family members.
  // ?lang=es-MX serves the translated copy (scripts/translate-content.ts), or English if this deploy has none.
  app.get("/plan/private", async (c) => {
    const origin = new URL(c.req.url).origin;
    const lang = c.req.query("lang");
    // The published plan's file, or the deployment's (the translated copy when it has one: a missing file can come back as the app's index.html, so planFile checks it's JSON).
    const res = await planFile(c.env, origin, "private", { lang: lang && (LANGS as readonly string[]).includes(lang) ? lang : undefined });
    if (!res.ok) return err(c, 503, "The private plan isn't available");
    return new Response(res.body, {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "Cookie" },
    });
  });
}
