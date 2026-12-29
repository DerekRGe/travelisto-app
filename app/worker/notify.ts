/**
 * Notifications (requirement D1): opt-in per person and per kind, Web Push first, email as a fallback.
 *
 *   ctx.waitUntil(notify(env, {
 *     to: travelerRecipients(),                    // account ids (byId), never names guessed from a string
 *     kind: "approval",
 *     title: say((w) => w.approval.opened.title(false)),   // the words, in every language: worker/notify-words.ts
 *     body: say((w) => w.approval.opened.approve(name, null, "silence")),
 *     url: "/approvals",
 *     dedupe: `approval:${id}`,                    // one notification per event per person, ever
 *   }));
 *
 * It never throws, and it does nothing at all without VAPID keys (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
 * VAPID_SUBJECT) or on a PR preview. Family members only ever receive `journal-post`, and never for a post
 * marked travelers-only (`travelersOnly: true`), so a notification can't tell them anything they can't read.
 */
import type { Lang, Role } from "../src/shared/api";
import { kindAllowedFor, NOTIFY_KINDS, type NotifyChannel, type NotifyKind, type NotifyPrefs, type PushPayload } from "../src/shared/notify";
import { accountFor, parseAccounts, parseUsers } from "./auth";
import { nameKey } from "../src/shared/name-key";
import { idOfEmail, type PersonId, travelerIds } from "./people";
import { accountLang, appRole, rosterNow } from "./accounts";
import { now } from "./db";
import type { Env } from "./env";
import { notifyEmail } from "./email-layout";
import { appLink } from "./invite";
import { NOTIFY_WORDS } from "./notify-words";
import { isPreview } from "./preview";
import { type PushOutcome, sendPush, type Vapid, unb64url } from "./webpush";
import { log } from "./log";
import { tripSettings } from "../src/shared/trip-settings";
import { tripData } from "./trip-context";

/** Text in the person's language: a plain string (used for everyone), or English plus an optional Spanish. */
export type Localized = string | ({ en: string } & Partial<Record<Lang, string>>);

/**
 * Who a notification is for, said outright: an account id (the normal form: a trip's data holds ids), a sign-in address of a member
 * (an operator or a caller that only has the address), or a display name (a legacy row that truly has no id). Nothing is guessed from
 * the shape of a string: a display name with an "@" in it is still a name, never an address.
 */
export type Recipient = { id: string } | { email: string } | { name: string };
export const byId = (id: string): Recipient => ({ id });
export const byEmail = (email: string): Recipient => ({ email });
export const byName = (name: string): Recipient => ({ name });
const label = (r: Recipient) => ("id" in r ? r.id : "email" in r ? r.email : r.name);

export interface NotifyMessage {
  /** Who to tell. Unknown ones (not on the trip now) are skipped. */
  to: readonly Recipient[];
  kind: NotifyKind;
  title: Localized;
  body: Localized;
  /** Same-origin path to open on tap, e.g. "/journal". Anything else becomes "/". */
  url: string;
  /** Names the event. The same key is never sent to the same person twice. */
  dedupe: string;
  /** About something only travelers can see: family members are always skipped. */
  travelersOnly?: boolean;
}

export type SkipReason = "unknown" | "not-allowed" | "opted-out" | "no-channel" | "already-sent" | "failed";
export interface NotifyResult {
  sent: { email: string; channel: "push" | "email" }[];
  skipped: { to: string; reason: SkipReason }[];
}

const EMPTY = (): NotifyResult => ({ sent: [], skipped: [] });

/** The VAPID keys, or null when the server isn't set up for push (then nothing is ever sent). */
export function vapidFor(env: Env): Vapid | null {
  if (vapidProblems(env).length) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY!.trim(), privateKey: env.VAPID_PRIVATE_KEY!.trim(), subject: env.VAPID_SUBJECT!.trim() };
}

const decodes = (s: string, bytes: number, first?: number) => {
  try {
    const b = unb64url(s);
    return b.length === bytes && (first === undefined || b[0] === first);
  } catch {
    return false;
  }
};

/**
 * What is wrong with the push setup, as `NAME:missing` or `NAME:malformed` (never a value): empty when push can
 * work. A value pasted with its `NAME=` label, or cut short, is malformed: a push signed with it would be refused,
 * so push stays off and the administrator is told which one (GET /api/notify `setup_problems`, Settings).
 * The public key is an uncompressed P-256 point (65 bytes, first 0x04), the private key 32 bytes, both base64url
 * (scripts/vapid.ts prints them); the subject is a mailto: or https: contact (RFC 8292).
 */
export function vapidProblems(env: Env): string[] {
  const out: string[] = [];
  const check = (name: "VAPID_PUBLIC_KEY" | "VAPID_PRIVATE_KEY" | "VAPID_SUBJECT", ok: (v: string) => boolean) => {
    const v = env[name]?.trim();
    if (!v) out.push(`${name}:missing`);
    else if (!ok(v)) out.push(`${name}:malformed`);
  };
  check("VAPID_PUBLIC_KEY", (v) => decodes(v, 65, 4));
  check("VAPID_PRIVATE_KEY", (v) => decodes(v, 32));
  check("VAPID_SUBJECT", (v) => /^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(v));
  return out;
}
export const emailConfigured = (env: Env) => Boolean(env.SEND_EMAIL && env.NOTIFY_FROM?.trim());

/** Every owner and traveler of the trip now, by account id. */
export const travelerRecipients = (): Recipient[] => travelerIds().map(byId);
/** Every traveler except one (the person who did the thing), by account id. */
export const travelersExceptId = (exceptId: string | undefined): Recipient[] => travelerIds().filter((id) => id !== exceptId).map(byId);
/** Every follower of the trip now, by account id. */
export async function familyReaders(_env: Env): Promise<Recipient[]> {
  return rosterNow().members.filter((m) => m.role === "follower").map((m) => byId(m.userId));
}

const pick = (text: Localized, lang: Lang) => (typeof text === "string" ? text : (text[lang] ?? text.en));
const safeUrl = (url: string) => (url.startsWith("/") && !url.startsWith("//") && !url.includes("\\") ? url : "/");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Who a recipient is, on the trip now. An id and an address name exactly one member. A name is the legacy form: it must match one
 * traveler and only one (two travelers whose names fold to the same text are ambiguous, so nobody is picked).
 */
async function resolve(env: Env, who: Recipient): Promise<{ id: PersonId; email: string; role: Role } | null> {
  if ("id" in who) {
    const m = rosterNow().byUser.get(who.id);
    return m ? { id: m.userId as PersonId, email: m.email, role: appRole(m.role) } : null;
  }
  if ("email" in who) {
    const email = who.email.trim().toLowerCase();
    const account = await accountFor(env, email);
    const id = idOfEmail(email);
    return account && id ? { id, email, role: account.role } : null;
  }
  const key = nameKey(who.name);
  const hits = Object.entries(parseUsers(env)).filter(([, name]) => nameKey(name) === key);
  const id = hits.length === 1 ? idOfEmail(hits[0][0]) : undefined;
  return hits.length === 1 && id ? { id, email: hits[0][0], role: "traveler" } : null;
}

const PREFS_SQL = "SELECT kind, enabled, channel FROM notify_prefs WHERE user_id=?";
const SUBS_SQL = "SELECT endpoint,p256dh,auth FROM push_subscriptions WHERE user_id=?";
interface PrefRow {
  kind: string;
  enabled: number;
  channel: NotifyChannel;
}
function prefsFrom(rows: readonly PrefRow[]): NotifyPrefs {
  const prefs: NotifyPrefs = { enabled: false, kinds: {} };
  for (const r of rows) {
    if (r.kind === "all") prefs.enabled = r.enabled === 1;
    else if ((NOTIFY_KINDS as readonly string[]).includes(r.kind)) prefs.kinds[r.kind as NotifyKind] = { enabled: r.enabled === 1, channel: r.channel };
  }
  return prefs;
}
/** A person's saved choices. No rows = never opted in. */
export async function readPrefs(env: Env, userId: PersonId): Promise<NotifyPrefs> {
  const { results } = await tripData().prepare(PREFS_SQL).bind(userId).all<PrefRow>();
  return prefsFrom(results);
}

/** Could the account's language be the answer in this trip? Not in one that offers English alone: nothing is read there. */
export const accountLangMatters = () => tripSettings().languages.some((l) => l !== "en");

/**
 * The language to write to a person in, as the app chooses it for them (`/api/me`, worker/state.ts): the one they picked in this
 * trip, else the one kept on their account (the portal's choice, `account_prefs`) when this trip offers it, else English. The
 * account is read only for a person with no choice in the trip, and only in a trip that offers another language than English:
 * one query on the shared database (`sendCost`, notify-triggers.ts). Never throws: a read that fails is English.
 */
export async function langFor(env: Env, userId: PersonId, inTrip: Lang | null | undefined): Promise<Lang> {
  if (inTrip) return inTrip;
  if (!accountLangMatters()) return "en";
  const onAccount = await accountLang(env, userId).catch(() => null);
  return onAccount && tripSettings().languages.includes(onAccount) ? onAccount : "en";
}

async function langOf(env: Env, userId: PersonId): Promise<Lang> {
  const row = await tripData().prepare("SELECT lang FROM user_prefs WHERE user_id=?").bind(userId).first<{ lang: Lang }>().catch(() => null);
  return langFor(env, userId, row?.lang);
}

interface Sub {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Push to every one of a person's devices. `ok`: at least one push service took it. `after`: the bookkeeping
 * (dead devices removed, the rest marked) for the caller to run in one batch with its own writes.
 */
async function pushTo(env: Env, vapid: Vapid, subs: Sub[], payload: PushPayload): Promise<{ ok: boolean; after: D1PreparedStatement[] }> {
  const outcomes: PushOutcome[] = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, { topic: payload.tag })));
  const t = now();
  const after = subs.map((s, i) => {
    const o = outcomes[i];
    if (o === "gone") return tripData().prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(s.endpoint);
    if (o === "ok") return tripData().prepare("UPDATE push_subscriptions SET last_ok_at=?, fail_count=0 WHERE endpoint=?").bind(t, s.endpoint);
    return tripData().prepare("UPDATE push_subscriptions SET failed_at=?, fail_count=fail_count+1 WHERE endpoint=?").bind(t, s.endpoint);
  });
  return { ok: outcomes.includes("ok"), after };
}

/** An email (HTML and plain text, worker/email-layout.ts) in the person's language. False when no sender is set up or the send fails. */
async function emailTo(env: Env, email: string, lang: Lang, title: string, body: string, url: string): Promise<boolean> {
  if (!emailConfigured(env)) return false;
  // The trip's own address (the engine serves many), unless the deployment sets one for all (invite.ts).
  const base = appLink(env);
  const mail = notifyEmail(lang, { title, body, url: base ? `${base}${url}` : null });
  try {
    await log.outbound("send-email", () => env.SEND_EMAIL!.send({ from: env.NOTIFY_FROM!.trim(), to: email, subject: mail.subject, html: mail.html, text: mail.text }), { target: "send_email" });
    return true;
  } catch (e) {
    log.error("notify.failed", e, { stage: "email" });
    return false;
  }
}

/** Claim (dedupe, email) before sending, so two calls for the same event never both send. A failed one may be tried again. */
async function claim(env: Env, dedupe: string, userId: PersonId, kind: NotifyKind, title: string, url: string): Promise<boolean> {
  const r = await tripData().prepare(
    `INSERT INTO notify_log (dedupe,user_id,kind,title,url,status,created_at) VALUES (?,?,?,?,?,'sending',?)
     ON CONFLICT(dedupe,user_id) DO UPDATE SET status='sending', attempts=attempts+1 WHERE notify_log.status='failed' AND notify_log.attempts < 3`,
  )
    .bind(dedupe, userId, kind, title, url, now())
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/** Send a notification. Never throws (callers hand it to ctx.waitUntil). */
export async function notify(env: Env, msg: NotifyMessage): Promise<NotifyResult> {
  const result = EMPTY();
  try {
    const vapid = vapidFor(env);
    if (!vapid || isPreview(env) || !(NOTIFY_KINDS as readonly string[]).includes(msg.kind) || !msg.dedupe) return result;
    const url = safeUrl(msg.url);
    const seen = new Set<string>();
    for (const who of msg.to) {
      try {
        const person = await resolve(env, who);
        if (!person) {
          result.skipped.push({ to: label(who), reason: "unknown" });
          continue;
        }
        if (seen.has(person.email)) continue;
        seen.add(person.email);
        // Family privacy: only kinds whose content they can already read, never a travelers-only item.
        if (!kindAllowedFor(person.role, msg.kind) || (msg.travelersOnly && person.role !== "traveler")) {
          result.skipped.push({ to: person.email, reason: "not-allowed" });
          continue;
        }
        // One round trip for the person's switches, devices and language (a cron tick's query budget: d1-budget.ts).
        const [prefRows, subRows, langRows] = await tripData().batch<Record<string, unknown>>([
          tripData().prepare(PREFS_SQL).bind(person.id),
          tripData().prepare(SUBS_SQL).bind(person.id),
          tripData().prepare("SELECT lang FROM user_prefs WHERE user_id=?").bind(person.id),
        ]);
        const prefs = prefsFrom(prefRows.results as unknown as PrefRow[]);
        const subs = subRows.results as unknown as Sub[];
        const tripLang = langRows.results[0]?.lang as Lang | undefined;
        const kindPref = prefs.kinds[msg.kind] ?? { enabled: true, channel: "auto" as const };
        if (!prefs.enabled || !kindPref.enabled) {
          result.skipped.push({ to: person.email, reason: "opted-out" });
          continue;
        }
        const canPush = kindPref.channel !== "email" && subs.length > 0;
        const canEmail = kindPref.channel !== "push" && emailConfigured(env);
        if (!canPush && !canEmail) {
          result.skipped.push({ to: person.email, reason: "no-channel" });
          continue;
        }
        // Read after the checks above, so a person who is sent nothing costs no query on the shared database.
        const lang = await langFor(env, person.id, tripLang);
        const title = clip(pick(msg.title, lang), 120);
        const body = clip(pick(msg.body, lang), 400);
        if (!(await claim(env, msg.dedupe, person.id, msg.kind, title, url))) {
          result.skipped.push({ to: person.email, reason: "already-sent" });
          continue;
        }
        let channel: "push" | "email" | null = null;
        const pushed = canPush ? await pushTo(env, vapid, subs, { title, body, url, kind: msg.kind, tag: msg.dedupe }) : null;
        if (pushed?.ok) channel = "push";
        // Email only when push didn't reach any device ("auto"), or when email is the chosen channel.
        else if (canEmail && (await emailTo(env, person.email, lang, title, body, url))) channel = "email";
        // The devices' bookkeeping and the log row, in one round trip.
        await tripData().batch([
          ...(pushed?.after ?? []),
          tripData().prepare("UPDATE notify_log SET status=?, channel=?, sent_at=? WHERE dedupe=? AND user_id=?").bind(channel ? "sent" : "failed", channel, channel ? now() : null, msg.dedupe, person.id),
        ]);
        if (channel) result.sent.push({ email: person.email, channel });
        else result.skipped.push({ to: person.email, reason: "failed" });
      } catch (e) {
        log.error("notify.failed", e, { stage: "recipient" });
        result.skipped.push({ to: label(who), reason: "failed" });
      }
    }
  } catch (e) {
    log.error("notify.failed", e, { stage: "send" });
  }
  if (result.sent.length || result.skipped.length) {
    const push = result.sent.filter((s) => s.channel === "push").length;
    const failed = result.skipped.filter((s) => s.reason === "failed").length;
    log.info(
      "notify.send",
      { kind: msg.kind as NotifyKind, to: msg.to.length, sent: result.sent.length, push, mailed: result.sent.length - push, skipped: result.skipped.length, failed },
      { outcome: result.sent.length ? "ok" : failed ? "failed" : "skipped" },
    );
  }
  return result;
}

/** "Send a test" from Settings: to this person's own devices (or email), ignoring their switches and the log. */
export async function notifyTest(env: Env, email: string): Promise<"push" | "email" | null> {
  try {
    const vapid = vapidFor(env);
    if (!vapid || isPreview(env)) return null;
    const userId = idOfEmail(email);
    if (!userId) return null; // the test goes to a member of this trip
    const lang = await langOf(env, userId);
    const { title, body } = (NOTIFY_WORDS[lang] ?? NOTIFY_WORDS.en).test;
    const { results: subs } = await tripData().prepare(SUBS_SQL).bind(userId).all<Sub>();
    const pushed = subs.length ? await pushTo(env, vapid, subs, { title, body, url: "/", kind: "test", tag: "test" }) : null;
    if (pushed?.after.length) await tripData().batch(pushed.after).catch((e) => log.error("db.write_failed", e, { part: "push_bookkeeping" }));
    const channel = pushed?.ok ? "push" : (await emailTo(env, email, lang, title, body, "/")) ? "email" : null;
    log.info("notify.send", { kind: "test", to: 1, sent: channel ? 1 : 0, push: channel === "push" ? 1 : 0, mailed: channel === "email" ? 1 : 0 }, { outcome: channel ? "ok" : "failed" });
    return channel;
  } catch (e) {
    log.error("notify.failed", e, { stage: "test" });
    return null;
  }
}
