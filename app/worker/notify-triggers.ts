/**
 * What triggers a notification (post-trip requirement D1) and the evening wrap-up nudge (D2).
 *
 *   runNotifyCron(env, now)            // the 5-minute cron: reminders, outcomes, deadlines, journal batches, documents, new places, prep, wrap-up
 *   onBacklogChange(env, { item })      // an idea's status changed (question / resolved)
 *   onPostPublished -> queueJournalPost // journal.ts: a post became visible
 *
 * Everything goes through `dispatch`, which adds what notify() doesn't know about:
 *  - quiet hours: nothing is sent between 22:00 and 07:00 in the person's own zone (notify_zone, sent by the browser when
 *    a device subscribes; travelers are on trip time, TRIP_TZ, during the trip). What is held back goes out at 07:00, one
 *    notification per kind. Things that would be stale by then (the evening wrap-up) are dropped instead.
 *  - a daily cap of DAILY_CAP notifications per person, a safety net.
 *  - an early look at notify_log so an event already sent costs one query, not a push.
 * Each event has a stable `dedupe` key, so the cron can look at the same thing every five minutes and nobody is told twice.
 * Without VAPID keys, or on a preview, every entry point returns at once and nothing is written.
 *
 * Who wants what is read ONCE per tick (`loadAudience`: everyone's switches and whether they have a device or
 * email). A trigger nobody wants is skipped before its own queries, and a person who hasn't opted in costs nothing.
 */
import { deadlineParts, isValidTimeZone, tripDayEnd } from "../src/shared/deadline";
import { questionAudience } from "../src/shared/idea-questions";
import { stopKeys } from "../src/shared/stops";
import { planDay, timeMinutes } from "../src/shared/stop-edits";
import { servedStopOrders } from "./stops";
import { servedStopEdits } from "./stop-edits";
import { perTrip, tripCurrencies, tripSettings } from "../src/shared/trip-settings";
import { kindAllowedFor, type NotifyKind } from "../src/shared/notify";
import type { BacklogItem } from "../src/shared/api";
import { planFile } from "./plan/published";
import { parseUsers } from "./auth";
import { all, bookingOut, getMeta, jsonObject, now as isoNow, type Row } from "./db";
import { stillToPay } from "../src/shared/to-pay";
import type { Env } from "./env";
import { isPreview } from "./preview";
import { accountLangMatters, byEmail, byId, byName, emailConfigured, familyReaders, notify, type NotifyMessage, type Recipient, travelerRecipients, travelersExceptId, vapidFor } from "./notify";
import { clip, type ExploreCounts, type L, type Outcome, say } from "./notify-words";
import { nameKey } from "../src/shared/name-key";
import { rosterNow } from "./accounts";
import { NOTIFY_KINDS } from "../src/shared/notify";
import { deployedProposals, proposalsAwaitingAnswers } from "./proposals";
import type { ProposalLike, ProposalPassRule } from "../src/shared/proposals";
import { log } from "./log";
import { d1Defer, d1Room, d1Usage } from "./d1-budget";
import { fullyBookedIds, isBookedTask, partiesOf, type PlanLike, type ReportLike } from "../src/shared/booked";
import { partyRows } from "./booking-parties";
import { includesPerson, peopleIn } from "../src/shared/plan/people";
import { emailOfId, idOfEmail, nameOf, namedRows, peopleNames, planNameText, resolvePerson, storedPeople, travelerIds } from "./people";

/** Notification tables are keyed by account id; this file reasons by sign-in address (it is what the audience is made of). */
const uid = (email: string) => idOfEmail(email) ?? email;
const addressOf = (id: string) => emailOfId(id) ?? id;
/** An address this file already resolved, as notify() takes it: the account id when there is one. */
const toRecipient = (email: string): Recipient => {
  const id = idOfEmail(email);
  return id ? byId(id) : byEmail(email);
};
import { tripData } from "./trip-context";

export const DAILY_CAP = 8;
export const QUIET_FROM = 22;
export const QUIET_TO = 7;
/** A journal batch goes out once nobody has posted for this long ... */
export const JOURNAL_QUIET_MS = 5 * 60_000;
/** ... or its oldest post has waited this long. */
export const JOURNAL_MAX_MS = 20 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How much of a name from the trip's data (a proposal, an idea, a plan item, a document) a notification quotes. */
const NAME_MAX = 50;

/** Is the server set up to send at all? (No keys, or a preview: every trigger is a no-op.) */
const active = (env: Env) => Boolean(vapidFor(env)) && !isPreview(env);

// ---------- dates and zones ----------
const tripDate = (t: number) => deadlineParts(new Date(t).toISOString(), tripSettings().timeZone).date;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const inTrip = (t: number) => tripDate(t) >= tripSettings().dates.windowStart && tripDate(t) <= tripSettings().dates.windowEnd;

const dayText = (date: string, lang: "en" | "es-MX") =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString(lang === "en" ? "en-US" : "es-MX", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "Fri, Feb 12, 18:00 trip time" from an instant (the trip's clock, the trip's country). */
const atText = (iso: string): L => {
  const p = deadlineParts(iso, tripSettings().timeZone);
  return { en: `${dayText(p.date, "en")}, ${p.time} ${tripSettings().country} time`, "es-MX": `${dayText(p.date, "es-MX")}, ${p.time} hora de ${tripSettings().country}` };
};
const dateL = (date: string): L => ({ en: dayText(date, "en"), "es-MX": dayText(date, "es-MX") });

/**
 * The sign-in address of a recipient, from the trip's roster now: an id is one member (a former member is nobody); an explicit address
 * is that address; a name (a legacy row with no id) must be one traveler's, and when two travelers' names fold to the same text it is
 * nobody's. A name is never read as an address, whatever it contains.
 */
function emailOf(env: Env, who: Recipient): string | null {
  if ("id" in who) return rosterNow().byUser.get(who.id)?.email ?? null;
  if ("email" in who) return who.email.trim().toLowerCase();
  const key = nameKey(who.name);
  const hits = Object.entries(parseUsers(env)).filter(([, name]) => nameKey(name) === key);
  return hits.length === 1 ? hits[0][0] : null;
}
/** People named by their roster names in the same tick (a proposal's waiting list): the exact name is one member, as names are unique as written. */
const rosterNamed = (names: readonly string[]): Recipient[] =>
  names.flatMap((n) => {
    const hits = rosterNow().members.filter((m) => m.name === n);
    return hits.length === 1 ? [byId(hits[0].userId)] : [];
  });
const isTravelerEmail = (env: Env, email: string) => email in parseUsers(env);

/** The zone a person's quiet hours are judged in. */
async function zoneOf(env: Env, email: string, t: number, aud?: Audience | null): Promise<string> {
  if (isTravelerEmail(env, email) && inTrip(t)) return tripSettings().timeZone;
  const tz = aud ? aud.zone(email) : ((await tripData().prepare("SELECT tz FROM notify_zone WHERE user_id=?").bind(uid(email)).first<{ tz: string }>().catch(() => null))?.tz ?? null);
  return tz && isValidTimeZone(tz) ? tz : tripSettings().timeZone;
}
async function localHour(env: Env, email: string, t: number, aud?: Audience | null): Promise<number> {
  return Number(deadlineParts(new Date(t).toISOString(), await zoneOf(env, email, t, aud)).time.slice(0, 2));
}
export const isQuietHour = (hour: number) => hour >= QUIET_FROM || hour < QUIET_TO;

// ---------- who wants what: read once per tick ----------
export interface Audience {
  /** Would `notify` reach this person for this kind at all (switched on, and a device or email to reach them on)? */
  wants(email: string, kind: NotifyKind): boolean;
  /** Does anyone want this kind? */
  any(kind: NotifyKind): boolean;
  readonly size: number;
  /** Already dealt with for this person, by the last week's log or the held-back queue? False = not known here: ask D1. */
  seen(dedupe: string, email: string): boolean;
  /** The person's saved time zone, if any. */
  zone(email: string): string | null;
  /** What quiet hours are holding back, oldest first. */
  readonly pending: readonly PendingRow[];
}
/** How far back loadAudience reads notify_log. Older events fall back to dispatch's own look at the log. */
const SEEN_DAYS = 7;

/**
 * Everyone's switches, channels and zones, what's held back, and the last week's log: one round trip, so a trigger
 * that was already sent costs the tick no query at all. Mirrors notify()'s own checks (worker/notify.ts), which still run.
 */
export async function loadAudience(env: Env, t = Date.now()): Promise<Audience> {
  const res = await tripData().batch<Record<string, unknown>>([
    tripData().prepare("SELECT user_id, kind, enabled, channel FROM notify_prefs"),
    tripData().prepare("SELECT DISTINCT user_id FROM push_subscriptions"),
    tripData().prepare("SELECT * FROM notify_pending ORDER BY id ASC"),
    tripData().prepare("SELECT dedupe, user_id, status, attempts FROM notify_log WHERE created_at>=?").bind(new Date(t - SEEN_DAYS * DAY).toISOString()),
    tripData().prepare("SELECT user_id, tz FROM notify_zone"),
  ]);
  const prefs = (res[0].results as unknown as { user_id: string; kind: string; enabled: number; channel: string | null }[]).map((r) => ({ ...r, email: addressOf(r.user_id) }));
  const subs = (res[1].results as unknown as { user_id: string }[]).map((r) => ({ email: addressOf(r.user_id) }));
  const pending = pendingRows(res[2].results as unknown as PendingStored[]);
  const key = (dedupe: string, email: string) => `${email.toLowerCase()}|${dedupe}`;
  const done = new Set<string>(pending.map((r) => key(r.dedupe, r.email)));
  for (const r of (res[3].results as unknown as { dedupe: string; user_id: string; status: string; attempts: number }[]).map((x) => ({ ...x, email: addressOf(x.user_id) }))) if (!(r.status === "failed" && r.attempts < 3)) done.add(key(r.dedupe, r.email));
  const zones = new Map((res[4].results as unknown as { user_id: string; tz: string }[]).map((r) => [addressOf(r.user_id).toLowerCase(), r.tz]));
  const devices = new Set(subs.map((r) => r.email.toLowerCase()));
  const mail = emailConfigured(env);
  const on = new Set(prefs.filter((r) => r.kind === "all" && r.enabled === 1).map((r) => r.email.toLowerCase()));
  const kinds = new Map<string, { enabled: boolean; channel: string }>();
  for (const r of prefs) if (r.kind !== "all") kinds.set(`${r.email.toLowerCase()}|${r.kind}`, { enabled: r.enabled === 1, channel: r.channel ?? "auto" });
  const wants = (email: string, kind: NotifyKind) => {
    const e = email.toLowerCase();
    if (!on.has(e)) return false;
    const k = kinds.get(`${e}|${kind}`) ?? { enabled: true, channel: "auto" };
    return k.enabled && ((k.channel !== "email" && devices.has(e)) || (k.channel !== "push" && mail));
  };
  const people = [...on];
  return {
    wants,
    any: (kind) => people.some((e) => wants(e, kind)),
    size: people.filter((e) => NOTIFY_KINDS.some((k) => wants(e, k))).length,
    seen: (dedupe, email) => done.has(key(dedupe, email)),
    zone: (email) => zones.get(email.toLowerCase()) ?? null,
    pending,
  };
}

// ---------- dispatch: quiet hours, the daily cap, one look at the log ----------
export interface Trigger extends Omit<NotifyMessage, "title" | "body" | "to"> {
  to: readonly Recipient[];
  title: L;
  body: L;
  /** The event in a few words ("New document: Packing list"): its line when several held back overnight go out as one. Without it, the title. */
  digest?: L;
  /** Held back during quiet hours means stale by morning: drop it instead of sending at 07:00. */
  drop?: boolean;
}

/** One look at the log for a person and an event, in one round trip: is it already dealt with, and how many were sent in the last day. */
async function logLook(env: Env, dedupe: string, email: string, t: number): Promise<{ done: boolean; sentToday: number }> {
  const [log1, held, sent] = await tripData().batch<Record<string, unknown>>([
    tripData().prepare("SELECT status, attempts FROM notify_log WHERE dedupe=? AND user_id=?").bind(dedupe, uid(email)),
    tripData().prepare("SELECT 1 AS x FROM notify_pending WHERE dedupe=? AND user_id=?").bind(dedupe, uid(email)),
    tripData().prepare(SENT_TODAY_SQL).bind(uid(email), new Date(t - DAY).toISOString()),
  ]);
  const r = log1.results[0] as { status: string; attempts: number } | undefined;
  const done = Boolean(r && !(r.status === "failed" && r.attempts < 3)) || held.results.length > 0;
  return { done, sentToday: Number(sent.results[0]?.n ?? 0) };
}
const SENT_TODAY_SQL = "SELECT COUNT(*) AS n FROM notify_log WHERE user_id=? AND status='sent' AND sent_at>=?";
/**
 * Shared-D1 queries one send may take (the tick's budget, worker/d1-budget.ts, meters only the shared D1). The send's
 * own reads and writes (the look at the log, notify()'s three) are on the trip's database and are not counted; what
 * is left is the log line the send adds to the scope, flushed to the shared logs at the end of the trip's part, and, in a
 * trip that offers another language than English, the read of the account's language for a person who chose none in the
 * trip (`langFor`, worker/notify.ts).
 */
export const sendCost = () => (accountLangMatters() ? 2 : 1);
const note = (env: Env, t: Trigger, email: string, status: "quiet" | "capped") =>
  tripData().prepare("INSERT OR IGNORE INTO notify_log (dedupe,user_id,kind,title,url,status,created_at) VALUES (?,?,?,?,?,?,?)").bind(t.dedupe, uid(email), t.kind, t.title.en, t.url, status, isoNow()).run();
async function sentToday(env: Env, email: string, t: number): Promise<number> {
  const r = await tripData().prepare(SENT_TODAY_SQL).bind(uid(email), new Date(t - DAY).toISOString()).first<{ n: number }>();
  return r?.n ?? 0;
}

/**
 * Send `trigger` to each person now, hold it until 07:00 (quiet hours), or skip it (the daily cap). Never throws.
 * Returns how many sends failed (they may be tried again: notify_log allows three attempts) and how many were put off
 * because the tick's D1 budget ran out (d1-budget.ts; the next tick raises them again). `aud`: the tick's
 * audience; read here when a caller outside the cron has none.
 */
export async function dispatch(env: Env, t: number, trigger: Trigger, aud?: Audience): Promise<{ failed: number; deferred: number }> {
  let failed = 0;
  let deferred = 0;
  if (!active(env)) return { failed, deferred };
  const audience = aud ?? (await loadAudience(env, t).catch(() => null));
  const reached = new Set<string>();
  for (const who of trigger.to) {
    try {
      const email = emailOf(env, who);
      if (!email || reached.has(email)) continue;
      reached.add(email);
      if (audience && !audience.wants(email, trigger.kind)) continue;
      const traveler = isTravelerEmail(env, email);
      if (!kindAllowedFor(traveler ? "traveler" : "family", trigger.kind) || (trigger.travelersOnly && !traveler)) continue;
      if (audience?.seen(trigger.dedupe, email)) continue;
      // No room left in this tick's D1 budget: leave it unlogged, so the next tick raises it again.
      if (!d1Room(env, sendCost())) {
        deferred++;
        d1Defer(env);
        continue;
      }
      const look = await logLook(env, trigger.dedupe, email, t);
      if (look.done) continue;
      if (isQuietHour(await localHour(env, email, t, audience))) {
        if (trigger.drop) await note(env, trigger, email, "quiet");
        else
          await tripData().prepare("INSERT OR IGNORE INTO notify_pending (user_id,kind,dedupe,title,body,url,travelers_only,created_at) VALUES (?,?,?,?,?,?,?,?)")
            .bind(uid(email), trigger.kind, trigger.dedupe, JSON.stringify(trigger.title), JSON.stringify(trigger.digest ? { ...trigger.body, digest: trigger.digest } : trigger.body), trigger.url, trigger.travelersOnly ? 1 : 0, isoNow())
            .run();
        continue;
      }
      if (look.sentToday >= DAILY_CAP) {
        await note(env, trigger, email, "capped");
        continue;
      }
      const r = await notify(env, { to: [toRecipient(email)], kind: trigger.kind, title: trigger.title, body: trigger.body, url: trigger.url, dedupe: trigger.dedupe, travelersOnly: trigger.travelersOnly });
      failed += r.skipped.filter((x) => x.reason === "failed").length;
    } catch (e) {
      failed++;
      log.error("notify.failed", e, { stage: "dispatch" });
    }
  }
  return { failed, deferred };
}

/** Where the one notification for several held back overnight opens, by kind. Its title is `held` in notify-words.ts. */
const DIGEST_URL = {
  approval: "/approvals",
  question: "/backlog",
  "idea-resolved": "/backlog",
  "booking-deadline": "/bookings",
  "journal-post": "/journal",
  "prep-overdue": "/prepare/tasks",
  document: "/documents",
  "explore-new": "/explore",
} as const;
type DigestKind = keyof typeof DIGEST_URL;
const isDigestKind = (kind: string): kind is DigestKind => kind in DIGEST_URL;

/** A held-back notification's words as stored: the title, the body, and its line in a digest (kept inside the body's JSON; rows held before that have none, and their title is the line). */
function heldWords(row: Pick<PendingRow, "title" | "body">): { title: L; body: L; digest: L } {
  const title = JSON.parse(row.title) as L;
  const { digest, ...body } = JSON.parse(row.body) as L & { digest?: L };
  return { title, body: body as L, digest: digest ?? title };
}

/** A held-back notification as stored (by person id), and as this file uses it (by address). */
type PendingStored = Omit<PendingRow, "email"> & { user_id: string };
const pendingRows = (rows: readonly PendingStored[]): PendingRow[] => rows.map(({ user_id, ...r }) => ({ ...r, email: addressOf(user_id) }));
interface PendingRow {
  id: number;
  email: string;
  kind: NotifyKind;
  dedupe: string;
  title: string;
  body: string;
  url: string;
  travelers_only: number;
}

/** Quiet hours are over for them: send what was held back, one notification per kind. */
export async function flushPending(env: Env, t: number, aud?: Audience): Promise<void> {
  const rows = aud ? aud.pending : pendingRows(await all<PendingStored>(tripData(), "SELECT * FROM notify_pending ORDER BY id ASC"));
  const byEmail = new Map<string, PendingRow[]>();
  for (const r of rows) byEmail.set(r.email, [...(byEmail.get(r.email) ?? []), r]);
  const exploreNow = new Map<string, ExploreNews | null>();
  for (const [email, list] of byEmail) {
    try {
      if (isQuietHour(await localHour(env, email, t, aud))) continue;
      const kinds = new Map<string, PendingRow[]>();
      // What was held about new places is said as it stands now, or not at all (`refreshExploreHeld`).
      for (const r of await refreshExploreHeld(env, t, list, exploreNow)) kinds.set(r.kind, [...(kinds.get(r.kind) ?? []), r]);
      for (const [kind, group] of kinds) {
        if (!d1Room(env, sendCost() + 2)) {
          d1Defer(env); // still held: the next tick sends it
          continue;
        }
        const ids = group.map((r) => r.id);
        const day = tripDate(t);
        if ((await sentToday(env, email, t)) >= DAILY_CAP) {
          await tripData().prepare("INSERT OR IGNORE INTO notify_log (dedupe,user_id,kind,title,url,status,created_at) VALUES (?,?,?,?,?,'capped',?)").bind(group[0].dedupe, uid(email), kind, "held", group[0].url, isoNow()).run();
        } else if (group.length === 1) {
          const g = group[0];
          const words = heldWords(g);
          await notify(env, { to: [toRecipient(email)], kind: g.kind, title: words.title, body: words.body, url: g.url, dedupe: g.dedupe, travelersOnly: !!g.travelers_only });
        } else {
          const lines = group.map((g) => heldWords(g).digest);
          const title = say((w) => w.held[isDigestKind(kind) ? kind : "other"](group.length));
          const body = say((_, lang) => clip(lines.map((x) => x[lang] ?? x.en).join(" · "), 300));
          await notify(env, { to: [toRecipient(email)], kind: group[0].kind, title, body, url: isDigestKind(kind) ? DIGEST_URL[kind] : "/", dedupe: `digest:${kind}:${day}:${group[0].dedupe}`, travelersOnly: group.every((g) => g.travelers_only) });
        }
        // The events folded into a digest (or held by the cap) are done: log them so the cron doesn't raise them again.
        await tripData().batch(group.map((g) => tripData().prepare("INSERT OR IGNORE INTO notify_log (dedupe,user_id,kind,title,url,status,created_at) VALUES (?,?,?,?,?,'merged',?)").bind(g.dedupe, uid(email), kind, "merged", g.url, isoNow())));
        await tripData().prepare(`DELETE FROM notify_pending WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).run();
      }
    } catch (e) {
      log.error("notify.failed", e, { stage: "flush" });
    }
  }
}

// ---------- content ----------
async function deployedContent(env: Env): Promise<Row | null> {
  try {
    const res = await planFile(env, "http://localhost", "content");
    return res.ok ? ((await res.json()) as Row) : null;
  } catch {
    return null;
  }
}
const list = (c: Row | null, key: string): Row[] => (c && Array.isArray(c[key]) ? (c[key] as Row[]) : []);
/** What the plan calls an item (hotel, restaurant, experience, leg), for a notification's text. */
function itemName(content: Row | null, id: string): string {
  for (const key of ["hotels", "restaurants", "experiences", "shopping", "transport"]) {
    const row = list(content, key).find((r) => r.id === id);
    if (row) return String(row.name_en ?? row.title ?? row.number ?? id);
  }
  return id;
}
/** Text that is safe on a lock screen: no money. */
const moneyWords = perTrip((s) => new RegExp(`[$€£¥]|${s.money.localSymbol.replace(/[$]/g, "\\$")}|\\b(?:${tripCurrencies(s).join("|")})\\b|\\d\\s*(?:dollars?|bucks)`, "i"));
const hasMoney = (s: string) => moneyWords().test(s);
const plain = (s: string | null | undefined, n: number) => (s && !hasMoney(s) ? clip(s.replace(/\s+/g, " ").trim(), n) : "");

// ---------- D1: approvals ----------
/** The rule an open proposal is judged by (the group's stored rule, src/shared/group-rules.ts), as the words name it. */
const passRule = (w: { rule: ProposalPassRule; needsAll: boolean }) => (w.needsAll ? "all" : w.rule === "majority" ? "majority" : "silence");

async function approvalTriggers(env: Env, t: number, aud: Audience) {
  let sets: ProposalLike[];
  try {
    sets = await deployedProposals(env);
  } catch {
    return;
  }
  const title = (id: string) => sets.find((s) => s.id === id)?.title ?? id;
  const isChoice = (id: string) => !!sets.find((s) => s.id === id)?.options?.length;
  const isOwners = (id: string) => sets.find((s) => s.id === id)?.decider === "owner";
  for (const w of await proposalsAwaitingAnswers(env, t, sets)) {
    const name = clip(w.title ?? w.id, NAME_MAX);
    if (w.ownerDecides) {
      // The owner's decision (roadmap 5.8): only the owners are asked, once. It has no deadline of its own.
      await dispatch(env, t, {
        to: rosterNamed(w.waitingOn),
        kind: "approval",
        title: say((x) => x.approval.owner.title),
        body: say((x) => x.approval.owner.body(name)),
        digest: say((x) => x.approval.owner.digest(name)),
        url: "/approvals",
        dedupe: `approval:owner:${w.id}`,
      }, aud);
      continue;
    }
    const when = w.closesAt ? atText(w.closesAt) : null;
    const left = w.closesAt ? Date.parse(w.closesAt) - t : Infinity;
    const choice = isChoice(w.id);
    if (left <= DAY && left > 0) {
      await dispatch(env, t, {
        to: rosterNamed(w.waitingOn),
        kind: "approval",
        title: say((x) => x.approval.closing.title(choice)),
        body: say((x, lang) => x.approval.closing.body(name, when?.[lang] ?? null, choice)),
        digest: say((x) => x.approval.closing.digest(name, choice)),
        url: "/approvals",
        dedupe: `approval:remind:${w.id}`,
      }, aud);
    } else if (left > DAY) {
      await dispatch(env, t, {
        to: rosterNamed(w.waitingOn),
        kind: "approval",
        title: say((x) => x.approval.opened.title(choice)),
        body: say((x, lang) => (choice ? x.approval.opened.choose(name, when?.[lang] ?? null) : x.approval.opened.approve(name, when?.[lang] ?? null, passRule(w)))),
        digest: say((x) => x.approval.opened.digest(name, choice)),
        url: "/approvals",
        dedupe: `approval:open:${w.id}`,
      }, aud);
    }
    if (w.deferred && !choice) {
      // Rule "majority": its 48 hours are up and nobody has answered, so it waits for the first answer.
      await dispatch(env, t, {
        to: rosterNamed(w.waitingOn),
        kind: "approval",
        title: say((x) => x.approval.waiting.title),
        body: say((x, lang) => x.approval.waiting.body(name, when?.[lang] ?? null)),
        digest: say((x) => x.approval.waiting.digest(name)),
        url: "/approvals",
        dedupe: `approval:deferred:${w.id}`,
      }, aud);
    }
  }
  // Outcomes the cron recorded in the last few days, to all three.
  const closed = await all<{ changeset_id: string; outcome: string }>(tripData(), "SELECT changeset_id, outcome FROM proposal_outcomes WHERE outcome IS NOT NULL AND closed_at >= ?", new Date(t - 3 * DAY).toISOString());
  for (const c of closed) {
    const name = clip(title(c.changeset_id), NAME_MAX);
    const outcome: Outcome = c.outcome !== "expired" ? (isChoice(c.changeset_id) ? "decided" : "passed") : isOwners(c.changeset_id) ? "declined" : "expired";
    await dispatch(env, t, {
      to: travelerRecipients(),
      kind: "approval",
      title: say((x) => x.approval.outcome.title(outcome)),
      body: say((x) => x.approval.outcome.body(name, outcome)),
      digest: say((x) => x.approval.outcome.digest(name, outcome)),
      url: "/approvals",
      dedupe: `approval:outcome:${c.changeset_id}`,
    }, aud);
  }
}

// ---------- D1: ideas ----------
const hash = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** An idea's status changed. `actor` is who changed it (nobody for triage): they aren't told about their own change. */
export async function onBacklogChange(env: Env, change: { item: Pick<BacklogItem, "id" | "title" | "status" | "created_by" | "created_by_id" | "resolution_note" | "question_for">; actor?: string | null; actorId?: string | null }): Promise<void> {
  try {
    if (!active(env)) return;
    const { item, actor } = change;
    const actorId = change.actorId ?? (actor ? resolvePerson(actor) : undefined);
    const t = Date.now();
    const title = clip(item.title, NAME_MAX);
    if (item.status === "question") {
      const q = plain(item.resolution_note, 140);
      const msg = (forGroup: boolean) => ({
        kind: "question" as const,
        title: say((x) => (forGroup ? x.question.title : x.question.sharerTitle)),
        body: say((x) => x.question.body(title, q)),
        digest: say((x) => x.question.digest(title)),
        url: "/backlog",
      });
      const key = `question:${item.id}:${hash(item.resolution_note ?? "")}`;
      const travelers = new Set<string>(travelerIds());
      const author = item.created_by_id && travelers.has(item.created_by_id) ? item.created_by_id : undefined;
      if (questionAudience(item) === "sharer" && author) {
        // For whoever added the idea (roadmap 5.20): only them.
        await dispatch(env, t, { ...msg(false), to: [byId(author)], dedupe: key });
      } else {
        // For the group: every traveler. Notices are kept per person under this one key, so when a `sharer` question is sent on ("Ask everyone") its author, told already, is not told again.
        await dispatch(env, t, { ...msg(true), to: travelersExceptId(actorId ?? undefined), dedupe: key });
      }
    } else if (item.status === "accepted" || item.status === "done" || item.status === "declined") {
      if (actorId && item.created_by_id ? actorId === item.created_by_id : actor && actor.toLowerCase() === item.created_by.toLowerCase()) return;
      const inPlan = item.status !== "declined";
      const reason = plain(item.resolution_note, 70);
      await dispatch(env, t, {
        to: [item.created_by_id ? byId(item.created_by_id) : byName(item.created_by)],
        kind: "idea-resolved",
        title: say((x) => (inPlan ? x.idea.inPlan.title : x.idea.declined.title)),
        body: say((x) => (inPlan ? x.idea.inPlan.body(title) : x.idea.declined.body(title, reason))),
        digest: say((x) => (inPlan ? x.idea.inPlan.digest(title) : x.idea.declined.digest(title))),
        url: "/backlog",
        dedupe: `idea:${item.id}:${item.status}`,
      });
    }
  } catch (e) {
    log.error("notify.failed", e, { stage: "backlog_change" });
  }
}

/** Triage acked these ideas: tell whoever should hear about their new status (each status once, thanks to the dedupe key). */
export async function notifyAckedIdeas(env: Env, ids: string[]): Promise<void> {
  try {
    if (!active(env) || !ids.length) return;
    const rows = namedRows(await all<Record<string, unknown>>(tripData(), `SELECT * FROM backlog WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids), { created_by_id: "created_by" }) as unknown as BacklogItem[];
    for (const item of rows) await onBacklogChange(env, { item, actor: null });
  } catch (e) {
    log.error("notify.failed", e, { stage: "acked_ideas" });
  }
}

// ---------- D1: bookings ----------
const endOfDay = tripDayEnd;

async function bookingTriggers(env: Env, t: number, aud: Audience) {
  const content = await deployedContent(env);
  const everyone = travelerRecipients();
  // A booking's stored list of people (ids, and "all") as the people to notify: the travelers it names, else everyone, else the reporter.
  const names = (stored: string | null, fallback: string): Recipient[] => {
    const parts = storedPeople(stored);
    if (!parts.length || parts.includes("all")) return everyone;
    const travelers = new Set<string>(travelerIds());
    const known = parts.filter((p) => travelers.has(p)).map(byId);
    return known.length ? known : [byId(fallback)];
  };
  // Free-cancellation cutoffs, 72 and 24 hours ahead.
  // Every active booking in one read: the cancellation cutoffs here, and what's still to pay (payDueTriggers).
  const active = await all<Row>(tripData(), "SELECT * FROM booking_reports WHERE status='active'");
  const rows = active.filter((r) => r.cancel_at != null || r.cancel_by != null) as unknown as { id: string; target_id: string; user_id: string; traveler_ids: string | null; cancel_at: string | null; cancel_tz: string | null; cancel_by: string | null }[];
  for (const r of rows) {
    const exact = r.cancel_at && !Number.isNaN(Date.parse(r.cancel_at));
    const ends = exact ? Date.parse(r.cancel_at!) : r.cancel_by ? endOfDay(r.cancel_by) : NaN;
    const left = ends - t;
    if (!(left > 0 && left <= 3 * DAY)) continue;
    const step = left <= DAY ? 24 : 72;
    const name = clip(itemName(content, r.target_id), NAME_MAX);
    const when: L = exact ? (() => { const p = deadlineParts(r.cancel_at!, r.cancel_tz && isValidTimeZone(r.cancel_tz) ? r.cancel_tz : tripSettings().timeZone); return { en: `${dayText(p.date, "en")}, ${p.time}`, "es-MX": `${dayText(p.date, "es-MX")}, ${p.time}` }; })() : dateL(r.cancel_by!);
    await dispatch(env, t, {
      to: names(r.traveler_ids, r.user_id),
      kind: "booking-deadline",
      title: say((x) => x.booking.cancel.title(step === 24)),
      body: say((x, lang) => x.booking.cancel.body(name, when[lang])),
      digest: say((x) => x.booking.cancel.digest(name)),
      url: "/bookings",
      dedupe: `booking-deadline:cancel${step}:${r.id}`,
    }, aud);
  }
  await payDueTriggers(env, t, aud, content, active);
  // Things someone said they would book, with a book-by date in the next 72 hours.
  const owners = await all<{ item_id: string; owner_id: string }>(tripData(), "SELECT item_id, owner_id FROM item_owners");
  if (!owners.length) return;
  const booked = new Set((await all<{ target_id: string }>(tripData(), "SELECT DISTINCT target_id FROM booking_reports WHERE status='active'")).map((x) => x.target_id));
  for (const o of owners) {
    if (booked.has(o.item_id)) continue;
    const it = [...list(content, "restaurants"), ...list(content, "experiences")].find((r) => r.id === o.item_id);
    const by = typeof it?.book_by === "string" ? it.book_by : "";
    if (!it || !by || it.status !== "chosen" || it.needs_booking !== "yes") continue;
    const left = endOfDay(by) - t;
    if (!(left > 0 && left <= 3 * DAY)) continue;
    const name = clip(itemName(content, o.item_id), NAME_MAX);
    await dispatch(env, t, {
      to: [byId(o.owner_id)],
      kind: "booking-deadline",
      title: say((x) => x.booking.toBook.title),
      body: say((x, lang) => x.booking.toBook.body(name, dateL(by)[lang])),
      digest: say((x) => x.booking.toBook.digest(name)),
      url: "/bookings",
      dedupe: `tobook:${o.item_id}:${by}`,
    }, aud);
  }
}

/** The day an item happens: a hotel's check-in, else its date. */
function itemDay(content: Row | null, id: string): string | undefined {
  for (const key of ["hotels", "restaurants", "experiences", "transport"]) {
    const row = list(content, key).find((r) => r.id === id);
    if (row) return typeof row.check_in === "string" ? row.check_in : typeof row.date === "string" ? row.date : undefined;
  }
  return undefined;
}

/**
 * Money still to pay that falls due today (src/shared/to-pay.ts: a hotel paid at check-in, or its own `due_on`): from 08:00 trip time,
 * once, tell whoever is expected to pay to mark it paid. The amount stays off the lock screen, like all money.
 */
async function payDueTriggers(env: Env, t: number, aud: Audience, content: Row | null, rows: Row[]) {
  const p = deadlineParts(new Date(t).toISOString(), tripSettings().timeZone);
  if (Number(p.time.slice(0, 2)) < 8) return;
  const today = p.date;
  if (!rows.some((r) => Number(r.is_deposit) === 1 && r.total_cost != null)) return;
  for (const d of stillToPay(rows.map(bookingOut))) {
    const itemsDay = itemDay(content, d.target_id);
    // Its own due day (Booking.com charging days before the stay), else the item's day.
    if ((d.due_on ?? itemsDay) !== today) continue;
    const name = clip(itemName(content, d.target_id), NAME_MAX);
    const hotel = list(content, "hotels").some((r) => r.id === d.target_id) && today === itemsDay;
    await dispatch(env, t, {
      to: [d.payer_id ? byId(d.payer_id) : byName(d.payer)],
      kind: "booking-deadline",
      title: say((x) => x.booking.payDue.title(hotel)),
      body: say((x) => x.booking.payDue.body(name)),
      digest: say((x) => x.booking.payDue.digest(name)),
      url: "/bookings?tab=booked",
      dedupe: `booking-due:${d.report.id}:${today}`,
    }, aud);
  }
}

// ---------- D1: journal ----------
interface PendingPost {
  post_id: string;
  /** The author's display name (stored as `author_id`, resolved when the batch is read). */
  author: string;
  author_id: string;
  trip_date: string;
  body: string;
  travelers_only: number;
  created_at: string;
}
/** journal.ts: a post became visible. Held a few minutes so a burst of posts is one notification. */
export async function queueJournalPost(env: Env, post: { id: string; author: string; trip_date: string; body: string; travelers_only: boolean }): Promise<void> {
  try {
    if (!active(env)) return;
    await tripData().prepare("INSERT OR IGNORE INTO notify_journal_pending (post_id,author_id,trip_date,body,travelers_only,created_at) VALUES (?,?,?,?,?,?)")
      .bind(post.id, resolvePerson(post.author) ?? `ghost:${post.author}`, post.trip_date, post.body.slice(0, 200), post.travelers_only ? 1 : 0, isoNow())
      .run();
  } catch (e) {
    log.error("notify.failed", e, { stage: "journal_queue" });
  }
}

/** A batch whose send failed is tried again on the next ticks, this many times in all, then dropped. */
export const JOURNAL_SEND_ATTEMPTS = 3;

async function journalTriggers(env: Env, t: number, aud: Audience) {
  const posts = (await all<Omit<PendingPost, "author"> & { author_id: string; attempts: number }>(tripData(), "SELECT * FROM notify_journal_pending ORDER BY created_at ASC")).map((p) => ({ ...p, author: nameOf(p.author_id) }));
  if (!posts.length) return;
  if (!aud.any("journal-post")) {
    await tripData().prepare("DELETE FROM notify_journal_pending").run(); // nobody to tell: never a stale batch later
    return;
  }
  const oldest = Date.parse(posts[0].created_at);
  const newest = Date.parse(posts[posts.length - 1].created_at);
  if (t - newest < JOURNAL_QUIET_MS && t - oldest < JOURNAL_MAX_MS) return;
  const family = await familyReaders(env);
  const travelers = travelerIds();
  let failed = 0;
  let deferred = 0;
  const send = async (to: Recipient, eligible: PendingPost[], travelersOnly: boolean) => {
    if (!eligible.length) return;
    const ids = eligible.map((p) => p.post_id).sort();
    const authors = clip([...new Set(eligible.map((p) => p.author))].join(", "), 60);
    const one = eligible.length === 1 ? eligible[0] : null;
    const snippet = one ? plain(one.body, 80) : "";
    const r = await dispatch(env, t, {
      to: [to],
      kind: "journal-post",
      title: say((x) => (one ? x.journal.one.title : x.journal.many.title(eligible.length))),
      body: say((x) => (one ? x.journal.one.body(one.author, snippet) : x.journal.many.body(authors))),
      digest: say((x) => (one ? x.journal.one.digest(one.author) : x.journal.many.digest(eligible.length))),
      url: "/journal",
      dedupe: `journal:${ids[0]}:${ids.length}`,
      travelersOnly,
    }, aud);
    failed += r.failed;
    deferred += r.deferred;
  };
  for (const reader of family) await send(reader, posts.filter((p) => !p.travelers_only), false);
  for (const id of travelers) {
    const mine = posts.filter((p) => p.author_id !== id);
    await send(byId(id), mine, mine.length > 0 && mine.every((p) => p.travelers_only));
  }
  if (deferred) return; // some readers wait for the next tick: the batch stays as it is (same posts, same dedupe key)
  const ids = posts.map((p) => p.post_id);
  const marks = ids.map(() => "?").join(",");
  // A failed send keeps the batch (same posts, same dedupe key) for the next tick, a bounded number of times.
  if (failed && Math.max(...posts.map((p) => p.attempts ?? 0)) + 1 < JOURNAL_SEND_ATTEMPTS)
    await tripData().prepare(`UPDATE notify_journal_pending SET attempts=attempts+1 WHERE post_id IN (${marks})`).bind(...ids).run();
  else await tripData().prepare(`DELETE FROM notify_journal_pending WHERE post_id IN (${marks})`).bind(...ids).run();
}

// ---------- trip documents (roadmap F.7) ----------
/**
 * A document is told about once none of its files has changed for this long, so adding it in two languages (the first file with the
 * document, the other language's a request later, worker/documents.ts) is one notification, not two. The cron reads the documents'
 * own rows: nothing is queued when a file is stored, and a stored file is the only thing that raises one.
 */
export const DOCUMENT_QUIET_MS = 10 * 60_000;
/** A change older than this is not told about (the cron was off, or this is the first run): news, not history. */
export const DOCUMENT_WITHIN_MS = 2 * DAY;

interface DocumentFileRow {
  document_id: string;
  audience: string;
  audience_ids: string | null;
  created_at: string;
  lang: string;
  title: string;
  version: number;
  updated_at: string;
  updated_by_id: string | null;
  change_note: string | null;
}

/** Of `ids`, those who have already opened one of these files at its current version (their `user_seen` marks, worker/documents.ts). */
async function alreadyOpened(id: string, files: readonly DocumentFileRow[], ids: readonly string[]): Promise<Set<string>> {
  const current = new Map(files.map((f) => [`document:${id}:${f.lang}`, f.updated_at]));
  const marks = await all<{ user_id: string; what: string; seen_at: string }>(
    tripData(),
    `SELECT user_id, what, seen_at FROM user_seen WHERE what IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...current.keys()]),
  );
  return new Set(marks.filter((m) => ids.includes(m.user_id) && m.seen_at >= (current.get(m.what) as string)).map((m) => m.user_id));
}

/** Who a document is for: every traveler (and owner), or the named ones of them. */
function documentReaders(row: Pick<DocumentFileRow, "audience" | "audience_ids">, travelers: ReadonlySet<string>): string[] {
  if (row.audience !== "named") return [...travelers];
  try {
    const ids = JSON.parse(row.audience_ids ?? "[]") as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && travelers.has(id)) : [];
  } catch {
    return [];
  }
}

/**
 * A new or replaced document: each traveler it is for is told once per change (its files' versions are the event), except whoever made
 * the change. Never a follower (`travelersOnly`, and the kind is not theirs), and a document for named people only to them: nobody else
 * learns its title. The title is trip data, said to its readers in their language (else the other's); it is never logged.
 */
async function documentTriggers(env: Env, t: number, aud: Audience) {
  const since = new Date(t - DOCUMENT_WITHIN_MS).toISOString();
  const rows = await all<DocumentFileRow>(
    tripData(),
    `SELECT d.id AS document_id, d.audience, d.audience_ids, d.created_at, d.change_note, f.lang, f.title, f.version, f.updated_at, f.updated_by_id
       FROM documents d JOIN document_files f ON f.document_id = d.id
      WHERE d.removed_at IS NULL AND d.id IN (SELECT document_id FROM document_files WHERE file_key IS NOT NULL AND updated_at >= ?)`,
    since,
  );
  const byDoc = new Map<string, DocumentFileRow[]>();
  for (const r of rows) byDoc.set(r.document_id, [...(byDoc.get(r.document_id) ?? []), r]);
  const travelers = new Set<string>(travelerIds());
  for (const [id, list] of byDoc) {
    const files = list.filter((r) => r.version > 0);
    const newest = files.reduce<DocumentFileRow | null>((a, r) => (!a || r.updated_at > a.updated_at ? r : a), null);
    if (!newest) continue;
    const at = Date.parse(newest.updated_at);
    if (!(t - at >= DOCUMENT_QUIET_MS && t - at <= DOCUMENT_WITHIN_MS)) continue;
    // New: its last file came within the quiet time of the document being added, so nobody can have been told of it yet. Otherwise a
    // file was replaced, or a language's file added, after it was told.
    const added = at - Date.parse(list[0].created_at) <= DOCUMENT_QUIET_MS;
    const to = documentReaders(list[0], travelers).filter((who) => who !== newest.updated_by_id);
    if (!to.length) continue;
    const titled = list.filter((r) => r.title);
    const titleIn = (lang: string) => clip((titled.find((r) => r.lang === lang) ?? titled[0])?.title ?? "", NAME_MAX);
    const state = files.map((f) => `${f.lang}.${f.version}`).sort().join("+");
    // What the owner said changed (R.11) is the body of an "updated" one, after the document's title. Someone who has already opened
    // the file that changed is not sent the line. It is typed text: never logged.
    const note = added ? null : newest.change_note;
    const changed = files.filter((f) => at - Date.parse(f.updated_at) <= DOCUMENT_QUIET_MS);
    const opened = note ? await alreadyOpened(id, changed, to) : new Set<string>();
    const send = (who: string[], line: string | null) =>
      dispatch(env, t, {
        to: who.map(byId),
        kind: "document",
        title: say((x) => (added ? x.document.added : x.document.updated).title),
        body: say((x, lang) => (line ? x.document.changed(titleIn(lang), line) : (added ? x.document.added : x.document.updated).body(titleIn(lang)))),
        digest: say((x, lang) => (added ? x.document.added : x.document.updated).digest(titleIn(lang))),
        url: `/documents/${encodeURIComponent(id)}`,
        dedupe: `document:${id}:${state}`,
        travelersOnly: true,
      }, aud);
    const told = to.filter((who) => !opened.has(who));
    if (told.length) await send(told, note);
    if (opened.size) await send([...opened], null);
  }
}

// ---------- new places in Explore (decided 2026-12-10, worker/discovery.ts) ----------
/** Options found longer ago than this are not told about (the cron was off, or the draft was never published): news, not history. */
export const EXPLORE_WITHIN_MS = 2 * DAY;
/** How much of an option's name the notification quotes. */
const EXPLORE_NAME_MAX = 30;
const EXPLORE_LIST: Record<string, { key: keyof ExploreCounts; rows: string; url: string }> = {
  restaurant: { key: "food", rows: "restaurants", url: "/food" },
  experience: { key: "things", rows: "experiences", url: "/experiences" },
  shop: { key: "shops", rows: "shopping", url: "/shopping" },
  hotel: { key: "hotels", rows: "hotels", url: "/hotels" },
};

const EXPLORE_DEDUPE = "explore-new:";
/** A run's lock older than this is not a running run (worker/triage.ts LOCK_MS; that file imports this one). */
const RUN_LOCK_MS = 60 * 60_000;
interface FoundRow {
  item_id: string;
  run_id: string;
  kind: string;
  found_at: string;
}
type ExploreNews = Required<Pick<Trigger, "title" | "body" | "digest" | "url">>;

/** Each of these options' status in the draft (null: it has none); an id with no row there is not in the map. */
async function draftStatuses(ids: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    for (const r of await all<{ id: string; status: string | null }>(tripData(), `SELECT id, status FROM plan_items WHERE id IN (${part.map(() => "?").join(",")})`, ...part)) out.set(r.id, r.status);
  }
  return out;
}

/**
 * What one run's notification says, from the plan people read now: how many of its options are there by Explore list, and a name or
 * two. "wait": one of its options is in the draft, not turned down, and the published plan does not hold it yet, so the run's news is
 * not whole and telling now would leave that option out for good (the run is told about once). null: nothing of the run is there to
 * see. An option turned down, or taken out of the draft, is left out and is not waited for.
 */
function exploreNews(content: Row | null, rows: readonly FoundRow[], draft: ReadonlyMap<string, string | null>): ExploreNews | "wait" | null {
  const counts: ExploreCounts = { food: 0, things: 0, shops: 0, hotels: 0 };
  const names: string[] = [];
  const lists = new Set<string>();
  for (const r of rows) {
    const where = EXPLORE_LIST[r.kind];
    const row = where && list(content, where.rows).find((x) => x.id === r.item_id);
    if (!row) {
      if (draft.has(r.item_id) && draft.get(r.item_id) !== "rejected") return "wait";
      continue;
    }
    if (row.status === "rejected") continue;
    counts[where.key]++;
    lists.add(where.url);
    if (typeof row.name_en === "string" && row.name_en) names.push(clip(row.name_en, EXPLORE_NAME_MAX));
  }
  if (!lists.size) return null;
  // Two names when one list has news, one when two do; with more, the counts fill the line.
  const quoted = names.slice(0, lists.size === 1 ? 2 : lists.size === 2 ? 1 : 0);
  return {
    title: say((x) => x.explore.found.title),
    body: say((x) => x.explore.found.body(counts, quoted)),
    digest: say((x) => x.explore.found.digest(counts)),
    url: lists.size === 1 ? [...lists][0] : "/explore",
  };
}

/**
 * Options the routine found on the trip's own sites to search: every traveler is told ONCE per run (the run is the event), with how
 * many there are by Explore list and a name or two, never once per option. Because a run is told about once, it is told about only
 * when it is whole: the run has let go of the trip (it may still report more while it holds the lock), and each option it reported is
 * in the published plan, or was turned down or taken out of the draft (`exploreNews`). Until then it waits: the cron reads the run's
 * rows again each tick, as it does a document's. Never a follower: they do not see options, and the kind is not theirs. An option's
 * name is trip data, and is never logged.
 */
async function exploreNewTriggers(env: Env, t: number, aud: Audience) {
  const found = await all<FoundRow>(tripData(), "SELECT item_id, run_id, kind, found_at FROM discovery_items WHERE found_at >= ? ORDER BY found_at, item_id", new Date(t - EXPLORE_WITHIN_MS).toISOString());
  if (!found.length) return;
  const [content, draft, lockRaw] = await Promise.all([deployedContent(env), draftStatuses(found.map((r) => r.item_id)), getMeta(tripData(), "triage_lock")]);
  const lock = jsonObject<{ run?: string; at?: string }>(lockRaw);
  const working = lock?.run && lock.at && t - Date.parse(lock.at) < RUN_LOCK_MS ? lock.run : null;
  const to = travelerIds().map(byId);
  const byRun = new Map<string, FoundRow[]>();
  for (const r of found) byRun.set(r.run_id, [...(byRun.get(r.run_id) ?? []), r]);
  for (const [run, rows] of byRun) {
    if (run === working) continue; // still at work: it may add more
    const news = exploreNews(content, rows, draft);
    if (!news || news === "wait") continue;
    await dispatch(env, t, { to, kind: "explore-new", ...news, dedupe: `${EXPLORE_DEDUPE}${run}`, travelersOnly: true }, aud);
  }
}

/**
 * Held-back "new places" notifications, as they are to be sent now. What was true when one was held (22:00) may not be by morning:
 * an option turned down or unpublished overnight is not announced. Each is written again from the plan people read now; one whose
 * run has nothing left to see, is no longer whole, or is too old to be news is dropped (its held row is deleted, nothing is sent).
 * `cache`: one answer per run for the whole flush.
 */
async function refreshExploreHeld(env: Env, t: number, held: readonly PendingRow[], cache: Map<string, ExploreNews | null>): Promise<PendingRow[]> {
  if (!held.some((r) => r.kind === "explore-new")) return [...held];
  let content: Row | null | undefined;
  const out: PendingRow[] = [];
  const dropped: number[] = [];
  for (const r of held) {
    if (r.kind !== "explore-new" || !r.dedupe.startsWith(EXPLORE_DEDUPE)) {
      out.push(r);
      continue;
    }
    const run = r.dedupe.slice(EXPLORE_DEDUPE.length);
    if (!cache.has(run)) {
      const rows = await all<FoundRow>(tripData(), "SELECT item_id, run_id, kind, found_at FROM discovery_items WHERE run_id = ? AND found_at >= ? ORDER BY found_at, item_id", run, new Date(t - EXPLORE_WITHIN_MS).toISOString());
      if (rows.length && content === undefined) content = await deployedContent(env);
      const news = rows.length ? exploreNews(content ?? null, rows, await draftStatuses(rows.map((x) => x.item_id))) : null;
      cache.set(run, news === "wait" ? null : news);
    }
    const news = cache.get(run);
    if (news) out.push({ ...r, title: JSON.stringify(news.title), body: JSON.stringify({ ...news.body, digest: news.digest }), url: news.url });
    else dropped.push(r.id);
  }
  if (dropped.length) await tripData().prepare(`DELETE FROM notify_pending WHERE id IN (${dropped.map(() => "?").join(",")})`).bind(...dropped).run();
  return out;
}

// ---------- D1: Prepare ----------
interface PrepLike {
  id: string;
  title: string;
  status?: string;
  opens?: string;
  due?: string;
  who: string;
  aliases?: string[];
  /** Plan items the task books: once all are booked it is done for everyone (src/shared/booked.ts). */
  items?: string[];
}
async function prepTriggers(env: Env, t: number, aud: Audience) {
  const today = tripDate(t);
  if (today >= tripSettings().dates.start) return; // never once the trip has started
  const content = await deployedContent(env);
  const tasks = (list(content, "prepTasks") as unknown as PrepLike[]).filter((x) => x.status === "active" && x.due);
  if (!tasks.length) return;
  // Stored by person id; this step reasons by display name (the audience is a list of names), so name them here.
  const overrides = await all<{ task_id: string; scope: string; user_id: string; state: string }>(tripData(), "SELECT task_id,scope,user_id,state FROM prep_overrides");
  const ticks = await all<{ item_id: string; user_id: string }>(tripData(), "SELECT item_id,user_id FROM checklist WHERE done=1");
  const ticked = new Set(ticks.map((x) => `${x.user_id}|${x.item_id}`));
  const everyone = travelerIds();
  // A task that books plan items is done once they are all booked, whoever ticked what: never a reminder for it.
  const reports = tasks.some((x) => x.items?.length) ? (await all<{ target_id: string; status: string; provider: string | null; confirmation_ref: string | null; traveler_ids: string | null }>(tripData(), "SELECT target_id,status,provider,confirmation_ref,traveler_ids FROM booking_reports WHERE status='active'")).map((r) => ({ ...r, traveler_ids: storedPeople(r.traveler_ids) })) as ReportLike[] : [];
  // Who is covered is decided by account id (a leg's travelers are ids in the plan, a booking keeps the ids it covers), never by the names the audience uses.
  const booked = fullyBookedIds({ transport: (list(content, "transport") as unknown as { travelers?: string }[]).map((l) => ({ ...l, traveler_ids: peopleIn(l.travelers, "travelers") })) as unknown as PlanLike["transport"] }, reports, travelerIds(), reports.length ? partiesOf(await partyRows(tripData())) : undefined);
  const until = dayDiff(today, tripSettings().dates.start);
  const finalWeek = until >= 1 && until <= 7;
  const hit = (task: PrepLike, state: string, person: string) => {
    const ids = new Set([task.id, ...(task.aliases ?? [])]);
    return overrides.some((o) => ids.has(o.task_id) && o.state === state && (o.scope === "group" || o.user_id === person));
  };
  const done = (task: PrepLike, name: string) => {
    if (isBookedTask(task, booked)) return true;
    const ids = [task.id, ...(task.aliases ?? [])];
    const who = task.who === "group" ? everyone : [name];
    return who.some((n) => ids.some((id) => ticked.has(`${n}|${id}`)));
  };
  for (const name of everyone) {
    const email = emailOf(env, byId(name));
    if (!email || !aud.wants(email, "prep-overdue")) continue;
    const open = tasks.filter((x) => (x.who === "all" || x.who === "group" || includesPerson(x.who, name)) && (!x.opens || x.opens <= today) && !hit(x, "skip", name) && !hit(x, "undated", name) && !done(x, name));
    if (finalWeek) {
      const todo = open.filter((x) => x.due! <= tripSettings().dates.start);
      if (!todo.length) continue;
      await dispatch(env, t, {
        to: [byId(name)],
        kind: "prep-overdue",
        title: say((x) => x.prep.finalWeek.title(todo.length)),
        body: say((x) => x.prep.finalWeek.body(clip(todo.slice(0, 3).map((y) => y.title).join(" · "), 80), todo.length)),
        url: "/prepare/tasks",
        dedupe: `prep-digest:${today}`,
        drop: true,
      }, aud);
      continue;
    }
    const late = open.filter((x) => x.due! < today);
    const fresh: PrepLike[] = [];
    for (const x of late) if (!(await tripData().prepare("SELECT 1 AS x FROM notify_marks WHERE mark=?").bind(`prep:${x.id}:${uid(email)}`).first())) fresh.push(x);
    if (!fresh.length) continue;
    const lateNames = fresh.length === 1 ? clip(fresh[0].title, NAME_MAX) : clip(fresh.map((x) => x.title).join(" · "), 70);
    const sent = await dispatch(env, t, {
      to: [byId(name)],
      kind: "prep-overdue",
      title: say((x) => x.prep.overdue.title(fresh.length)),
      body: say((x) => x.prep.overdue.body(lateNames, fresh.length)),
      digest: say((x) => x.prep.overdue.digest(lateNames, fresh.length)),
      url: "/prepare/tasks",
      dedupe: fresh.length === 1 ? `prep:${fresh[0].id}` : `prep-batch:${email}:${hash(fresh.map((x) => x.id).sort().join(","))}`,
    }, aud);
    if (sent.deferred) continue; // not sent yet: no mark, so the next tick raises it again
    await tripData().batch(fresh.map((x) => tripData().prepare("INSERT OR IGNORE INTO notify_marks (mark,at) VALUES (?,?)").bind(`prep:${x.id}:${uid(email)}`, isoNow())));
  }
}

// ---------- D2: the evening wrap-up ----------
export interface WrapUpNeeds {
  stops: number;
  costs: boolean;
  photos: boolean;
}
/** Not before this (trip time, minutes after midnight) ... */
export const WRAP_UP_EARLIEST = 18 * 60;
/** ... nor after this: quiet hours start at 22:00. */
export const WRAP_UP_LATEST = 21 * 60 + 30;
/** This long after the person's last timed stop of the day. */
export const WRAP_UP_AFTER_MIN = 45;

type DayStop = { ref?: string; kind?: string; group?: string; time?: string; title: string };
const mineOn = (name: string) => (s: { group?: string }) => !s.group || includesPerson(s.group, resolvePerson(name));

/** The day as the travelers edited it (orders, today's edits, Went / Skip), the same planDay the app uses. */
async function editedDay(env: Env, content: Row | null, date: string) {
  const days = new Map(list(content, "days").map((d) => [String(d.date), (d.stops as DayStop[] | undefined) ?? []]));
  const [orders, edits, outcomes] = await Promise.all([
    servedStopOrders(tripData()).catch(() => []),
    servedStopEdits(tripData()).catch(() => []),
    all<{ stop_key: string; outcome: "done" | "skipped" }>(tripData(), "SELECT stop_key, outcome FROM stop_outcomes WHERE stop_key LIKE ?", `${date}~%`),
  ]);
  const generatedAt = typeof content?.generatedAt === "string" ? content.generatedAt : undefined;
  return planDay<DayStop>(date, (d) => days.get(d), { orders: new Map(orders.map((o) => [o.date, o])), edits, outcomes: new Map(outcomes.map((o) => [o.stop_key, o.outcome])), generatedAt }).stops;
}

/** When this person's wrap-up goes out, in trip-time minutes: 45 minutes after their last timed stop, between 18:00 and 21:30. */
export function wrapUpAt(stops: readonly { stop: DayStop }[], name: string): number {
  const times = stops.filter(({ stop }) => stop.kind !== "transport" && mineOn(name)(stop)).map(({ stop }) => timeMinutes(stop.time)).filter((m): m is number => m !== undefined);
  const last = times.length ? Math.max(...times) : -Infinity;
  return Math.min(WRAP_UP_LATEST, Math.max(WRAP_UP_EARLIEST, last + WRAP_UP_AFTER_MIN));
}

/**
 * What someone still has to do for a trip day: stops (as edited) whose time has passed and nobody marked, costs not
 * added, no photos or entry yet. `nowMin`: trip-time minutes now; a stop with no time counts once the wrap-up is due.
 */
async function needsFrom(env: Env, planned: { stop: DayStop; outcome?: string }[], date: string, name: string, nowMin: number): Promise<WrapUpNeeds> {
  const real = planned.filter(({ stop }) => stop.kind !== "transport" && mineOn(name)(stop));
  const passed = real.filter(({ stop }) => (timeMinutes(stop.time) ?? 0) <= nowMin);
  const id = resolvePerson(name) ?? name;
  const spends = await tripData().prepare("SELECT 1 AS x FROM expenses WHERE date=? AND (paid_by_id=? OR created_by_id=?) LIMIT 1").bind(date, id, id).first();
  const posted = await tripData().prepare("SELECT 1 AS x FROM journal_posts WHERE trip_date=? AND author_id=? LIMIT 1").bind(date, id).first();
  return { stops: passed.filter((r) => !r.outcome).length, costs: real.length > 0 && !spends, photos: !posted };
}

async function wrapUpTriggers(env: Env, t: number, aud: Audience) {
  const today = tripDate(t);
  const p = deadlineParts(new Date(t).toISOString(), tripSettings().timeZone);
  const nowMin = Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3, 5));
  if (today < tripSettings().dates.start || today > tripSettings().dates.end || nowMin < WRAP_UP_EARLIEST || nowMin >= QUIET_FROM * 60) return;
  const people = travelerIds().flatMap((name) => {
    const email = emailOf(env, byId(name));
    return email && aud.wants(email, "wrap-up") ? [{ name, email }] : [];
  });
  if (!people.length) return;
  const content = await deployedContent(env);
  const planned = await editedDay(env, content, today);
  for (const { name, email } of people) {
    if (nowMin < wrapUpAt(planned, name)) continue;
    // Already told today: costs nothing, so the room left goes to whoever hasn't been yet.
    if (aud.seen(`wrap-up:${today}`, email)) continue;
    if (!d1Room(env, sendCost() + 3)) {
      d1Defer(env); // the next tick asks again
      continue;
    }
    if (await tripData().prepare("SELECT 1 AS x FROM wrap_up_days WHERE user_id=? AND date=?").bind(idOfEmail(email) ?? email, today).first()) continue;
    const n = await needsFrom(env, planned, today, name, nowMin);
    if (!n.stops && !n.costs && !n.photos) continue;
    await dispatch(env, t, {
      to: [byId(name)],
      kind: "wrap-up",
      title: say((x) => x.wrapUp.title),
      body: say((x) => x.wrapUp.body(n.stops, n.costs, n.photos)),
      url: "/wrap-up",
      dedupe: `wrap-up:${today}`,
      drop: true,
    }, aud);
  }
}

// ---------- the cron ----------
/**
 * The 5-minute cron's notification work. Each step is independent: one failing never stops the rest. Who wants what
 * is read once; with nobody opted in it ends there, and a step whose kind nobody wants doesn't run.
 */
export async function runNotifyCron(env: Env, t = Date.now()): Promise<void> {
  if (!active(env)) return;
  const aud = await loadAudience(env, t);
  if (!aud.size) return;
  const steps: [string, NotifyKind | null, () => Promise<unknown>][] = [
    ["held_back", null, () => flushPending(env, t, aud)],
    ["approvals", "approval", () => approvalTriggers(env, t, aud)],
    ["bookings", "booking-deadline", () => bookingTriggers(env, t, aud)],
    ["journal", null, () => journalTriggers(env, t, aud)], // always: it also empties its queue
    ["documents", "document", () => documentTriggers(env, t, aud)],
    ["explore_new", "explore-new", () => exploreNewTriggers(env, t, aud)],
    ["prepare", "prep-overdue", () => prepTriggers(env, t, aud)],
    ["wrap_up", "wrap-up", () => wrapUpTriggers(env, t, aud)],
  ];
  for (const [name, kind, run] of steps) {
    if (kind && !aud.any(kind)) continue;
    await run().catch((e) => log.error("notify.failed", e, { stage: "cron_step", step: name }));
  }
  const use = d1Usage(env);
  if (use?.deferred) log.warn("notify.deferred", { n: use.deferred, queries: use.used, limit: use.limit });
}
