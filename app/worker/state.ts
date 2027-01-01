/** The signed-in person, their settings, the people-layer snapshot and the travelers' private plan. */
import { z } from "zod";
import { type Approval, type Attachment, type BacklogItem, type Comment, type Lang, LANGS, type Me, type PeopleState, type Vote } from "../src/shared/api";
import { planFile } from "./plan/published";
import { ATTACHMENT_COLS } from "./attachments";
import { isAdmin, parseUsers } from "./auth";
import { all, attachmentOut, bookingOut, checklistOut, emailOut, expenseOut, now, quoteOut, refundOut, type Row } from "./db";
import type { App } from "./env";
import { latestFxRead } from "./fx";
import { err, lang, parse } from "./http";
import { prepRead } from "./prep";
import { spendPromptRead } from "./spend-prompts";
import { checkinRead } from "./presence";
import { ownerRead } from "./owners";
import { partyRead } from "./booking-parties";
import { exploreAddedRead } from "./plan/explore-added";
import { photoUploadRead } from "./plan/photo-uploads";
import { emptyOn, type Read, readTogether } from "./reads";
import { stopOrderRead, stopOutcomeRead } from "./stops";
import { stopEditRead } from "./stop-edits";
import { availabilityRead } from "./availability";
import { photoRequestRead } from "./photo-requests";
import { isPreview } from "./preview";
import { isReadOnlyTrip } from "./trip-life-guard";
import { tripBookingAddress, triageStatusRead } from "./triage";
import { proposalRecordsRead } from "./proposals";
import { settleByEmail } from "./follower-records";
import { namedRows, peopleMap } from "./people";
import { groupRulesRead } from "./group-rules";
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
    const db = tripData();
    const userId = c.get("userId");
    // The trip's database in one call, the shared one beside it: none of these waits for another.
    const [{ pref, welcome, rules }, onAccount, switches] = await Promise.all([
      readTogether(db, {
        pref: { stmts: [db.prepare("SELECT lang FROM user_prefs WHERE user_id=?").bind(userId)], out: ([[row]]) => (row?.lang as Lang | undefined) ?? null, failed: emptyOn("user_prefs", null) } satisfies Read<Lang | null>,
        welcome: { stmts: [db.prepare("SELECT 1 AS n FROM user_seen WHERE user_id=? AND what='family-welcome'").bind(userId)], out: ([rows]) => rows.length > 0, failed: emptyOn("user_seen", false) } satisfies Read<boolean>,
        rules: groupRulesRead(db),
      }),
      accountLang(c.env, userId).catch(emptyOn("account_prefs", null)),
      // Feature switches (roadmap O.11): the release, this trip's early ones and the local preview, decided here; read with useSwitch.
      tripSwitchStates(c.env, new URL(c.req.url), currentTripId()),
    ]);
    const me: Me = {
      id: c.get("userId"),
      name: c.get("user"),
      email: c.get("email"),
      role: c.get("role"),
      travelers: Object.values(parseUsers(c.env)),
      ...(c.get("role") === "family" ? { added_by: c.get("addedBy") } : {}),
      ...(isAdmin(c) ? { admin: true } : {}),
      // The trip's own choice wins; else the one made on the account (the portal's language buttons).
      lang: pref ?? onAccount,
      ...(welcome ? { welcome_seen: true } : {}),
      ...(isPreview(c.env) ? { preview: true } : {}),
      // An archived trip (roadmap U.5c): the app shows it read-only, as for a preview (worker/trip-life-guard.ts refuses the writes).
      ...(isReadOnlyTrip(currentTrip()) ? { archived: true } : {}),
      group_rules: rules,
      // The way back to every trip (roadmap U.3): the portal's address from the engine's setting, never a written-in host. Left out when none is set.
      ...(c.env.PORTAL_HOST?.trim() ? { portal_url: tripUrl(c.req.raw, c.env.PORTAL_HOST.trim()) } : {}),
      switches,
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
    const userId = c.get("userId");
    const rows = (sql: string): Read<Row[]> => ({ stmts: [db.prepare(sql)], out: ([r]) => r });
    // Everything the answer needs from the trip's database is ONE call (worker/reads.ts): one round trip to its Durable Object and one
    // transaction, so every list is from the same moment, and the plan's publish time with them.
    const [read, bookings_email] = await Promise.all([
      readTogether(db, {
        backlog: rows("SELECT * FROM backlog ORDER BY created_at DESC"),
        votes: rows("SELECT * FROM votes"),
        comments: rows("SELECT * FROM comments ORDER BY created_at ASC"),
        approvals: rows("SELECT * FROM approvals"),
        // Active here; closed ones separately below, so nothing that lists "what's booked" has to filter them.
        bookings: rows("SELECT * FROM booking_reports WHERE status='active' ORDER BY created_at DESC"),
        // Cancelled and replaced bookings keep their payment (src/shared/payments.ts). /api/state is travelers only (auth.ts).
        closedBookings: rows("SELECT * FROM booking_reports WHERE status<>'active' AND cost IS NOT NULL ORDER BY created_at DESC"),
        refunds: rows("SELECT * FROM booking_refunds ORDER BY created_at ASC"),
        quotes: rows("SELECT * FROM price_quotes ORDER BY created_at DESC"),
        checklist: rows("SELECT * FROM checklist"),
        expenses: rows("SELECT * FROM expenses ORDER BY date DESC, created_at DESC"),
        // The email body never goes to the browser: only triage reads it.
        emails: rows("SELECT id,user_id,subject,attachments,received_at,synced_at,result,target_id,finished_by_hand FROM inbound_emails ORDER BY received_at DESC"),
        attachments: rows(ATTACHMENT_COLS + " ORDER BY created_at DESC"),
        // When the current plan version was published: an open page with an older copy reads the plan again (src/lib/content.ts). Used only when `added` cannot be read.
        published: rows("SELECT published_at FROM plan_versions ORDER BY version DESC LIMIT 1"),
        proposals: { ...proposalRecordsRead(db), failed: emptyOn("proposals", []) },
        triage: triageStatusRead(c.env, db),
        fx_latest: latestFxRead(db),
        prep: prepRead(db, userId),
        prompts: spendPromptRead(db, userId),
        stops: stopOutcomeRead(db),
        orders: stopOrderRead(db),
        checkins: checkinRead(db),
        owners: ownerRead(db),
        edits: stopEditRead(db),
        group_rules: groupRulesRead(db),
        hours: availabilityRead(db),
        parties: partyRead(db),
        photoRequests: photoRequestRead(db),
        // Options added by hand that no publish holds yet, and those still waiting for their details: shown in Explore at once.
        added: exploreAddedRead(db),
        // Place photos travelers uploaded that no publish holds yet: shown at once.
        uploads: photoUploadRead(db),
      }),
      tripBookingAddress(c.env),
    ]);
    const { backlog, votes, comments, approvals } = read;
    const state: PeopleState = {
      me: { id: c.get("userId"), name: c.get("user"), email: c.get("email"), role: c.get("role"), travelers: Object.values(parseUsers(c.env)) },
      people: peopleMap(),
      backlog: namedRows(backlog, { created_by_id: "created_by" }) as unknown as BacklogItem[],
      votes: namedRows(votes, { user_id: "user" }) as unknown as Vote[],
      comments: namedRows(comments, { user_id: "user" }) as unknown as Comment[],
      approvals: namedRows(approvals, { user_id: "user" }) as unknown as Approval[],
      bookings: read.bookings.map(bookingOut),
      closed_bookings: read.closedBookings.map(bookingOut),
      refunds: read.refunds.map(refundOut),
      quotes: read.quotes.map(quoteOut),
      checklist: read.checklist.map(checklistOut),
      ...read.prep,
      expenses: read.expenses.map(expenseOut),
      ...read.prompts,
      ...read.stops,
      ...read.orders,
      ...read.checkins,
      ...read.owners,
      ...read.parties,
      ...read.added,
      ...read.uploads,
      ...read.edits,
      ...read.hours,
      ...read.photoRequests,
      proposals: read.proposals,
      group_rules: read.group_rules,
      emails: read.emails.map(emailOut),
      attachments: read.attachments.map(attachmentOut),
      triage: { ...read.triage, bookings_email },
      plan_published_at: read.added.plan_published_at !== undefined ? read.added.plan_published_at : ((read.published[0]?.published_at as string | undefined) ?? null),
      fx_latest: read.fx_latest,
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
