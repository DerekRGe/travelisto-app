/** Triage automation (docs/automation.md) and the /api/triage routes the routine uses. */
import { type Read } from "./reads";
import { z } from "zod";
import { type Approval, type Attachment, BACKLOG_STATUSES, BACKLOG_TYPES, type BacklogItem, type Comment, type TriageStatus, type Vote } from "../src/shared/api";
import { assistantOf, canWake, tripAssistant, wakeRequest } from "./assistant";
import { ATTACHMENT_COLS } from "./attachments";
import { commentRows } from "./backlog";
import { QUESTION_FOR } from "../src/shared/idea-questions";
import { asPersonId, type PersonId, namedRows, peopleNames, resolveMember, travelerIds } from "./people";
import { rosterNow } from "./accounts";
import { approvalRows } from "./proposals";
import { bookingBody, bookingFields, type BookingInput, cancelBooking, dueOnError, insertBooking, paidByError, prepareBooking, statusNote, supersedeBody, supersedeBooking } from "./bookings";
import { requireKnownTarget } from "./catalog";
import { pendingPhotoRequests } from "./photo-requests";
import { pendingStopEdits, pendingStopPlaces, pendingStopReviews } from "./stop-edits";
import { all, attachmentOut, bookingOut, emailOut, getMeta, metaStmt, now, type Row } from "./db";
import type { App, Ctx, Env } from "./env";
import { err, optText, parse, targetId } from "./http";
import { notifyAckedIdeas } from "./notify-triggers";
import { appliedOrderStmts, appliedOrdersBody, pendingStopOrders } from "./stops";
import { log } from "./log";
import { currentTripId, tripData } from "./trip-context";
import { bookingAddress } from "./booking-address";
import { hasFiles } from "./files";
import { ownRun, revokeRun } from "./agent";
import { triageResourceFile, triageResources } from "./resources";
import { activeSavedParty, partyRows, settleEmailCoverage } from "./booking-parties";
import type { PendingKey } from "../src/shared/triage-pending";
import { SENDER_UNCONFIRMED_MARK } from "./email-auth";
import { discoverState, noteDiscoverTried, registerDiscoveryRoutes } from "./discovery";

/** Saved booking parties the routine can use, with current traveler ids and names. */
async function triageParties(db: D1Database) {
  const everyone = travelerIds();
  return (await partyRows(db)).flatMap((p) => {
    const ids = activeSavedParty(p.traveler_ids, everyone);
    return ids.length ? [{ item_id: p.item_id, traveler_ids: ids, travelers: peopleNames(ids), set_at: p.set_at }] : [];
  });
}

// ---------- triage automation (docs/automation.md) ----------
// Anything the triage run needs to pick up marks the queue dirty. A cron (every 5 min) starts the
// cloud agent once things have been quiet for 2 minutes, unless a run holds the lock. A write also wakes it when the quiet period
// ends (worker/routine-waker.ts, roadmap 5.15), so a burst of writes is one run; the cron is the fallback.
export const QUIET_MS = 2 * 60_000;
const LOCK_MS = 60 * 60_000;
const MIN_GAP_MS = 15 * 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

interface Lock { run: string; at: string }
const parseLock = (v: string | null): Lock | null => {
  try {
    return v ? (JSON.parse(v) as Lock) : null;
  } catch {
    return null;
  }
};
const lockLive = (l: Lock | null, t = Date.now()) => !!l && t - Date.parse(l.at) < LOCK_MS;

/** This trip's booking address, null when email is not set up (or its token can't be read just now: the app then says nothing). */
export async function tripBookingAddress(env: Env): Promise<string | null> {
  const id = currentTripId();
  if (!id) return null;
  try {
    return await bookingAddress(env, id);
  } catch (e) {
    log.warn("db.read_degraded", { part: "trips" }, { err: e });
    return null;
  }
}

/** A trip made with the setup form waits for its first outline until the kickoff run marks it done; once its route sketches are with the owner it waits for their choice, not the run. */
const kickoffWaiting = (setup: string | null, doneAt: string | null, stage: string | null) => !!setup && !doneAt && stage !== "research";

const STATUS_KEYS = ["triage_lock", "setup", "kickoff_done_at", "kickoff_stage", "triage_started_at", "triage_finished_at"] as const;
/** All of it but the booking address, which is in the shared database (`tripBookingAddress`). */
export const triageStatusRead = (env: Env, db: D1Database): Read<Omit<TriageStatus, "bookings_email">> => ({
  stmts: [db.prepare(`SELECT key,value FROM meta WHERE key IN (${STATUS_KEYS.map(() => "?").join(",")})`).bind(...STATUS_KEYS)],
  out: ([rows]) => {
    const meta = (k: (typeof STATUS_KEYS)[number]) => (rows.find((r) => r.key === k)?.value as string | undefined) ?? null;
    const assistant = tripAssistant(env);
    const lock = parseLock(meta("triage_lock"));
    const [setup, kickoffDone, kickoffStage] = [meta("setup"), meta("kickoff_done_at"), meta("kickoff_stage")];
    return {
      // No outline is coming where no assistant runs, on this copy or this trip.
      kickoff_waiting: !!assistant && kickoffWaiting(setup, kickoffDone, kickoffStage),
      enabled: !!assistant && canWake(env),
      assistant: assistant ?? undefined,
      by_hand: !assistant,
      // Whether the host has an assistant at all, so Settings can offer the trip's own switch for it (roadmap G.11).
      assistant_offered: assistantOf(env.ASSISTANT) !== null,
      scheduled: !!assistant && !canWake(env) && !!env.AGENT_TOKEN,
      running: lockLive(lock),
      last_started_at: (lockLive(lock) ? lock!.at : meta("triage_started_at")) ?? null,
      last_finished_at: meta("triage_finished_at"),
      files_enabled: hasFiles(env),
    };
  },
  // A real fault, never read as "no lock, never synced" (as `getMeta`).
  failed: (e) => {
    log.error("db.read_failed", e, { part: "meta" });
    throw e;
  },
});

/** The routine's host, for the outbound log line (never the URL: it names the routine). */
const fireHost = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "invalid-url";
  }
};

/** What one trip's part of the tick found (the cron step's result): only "due" and "stuck" ask for the routine. */
export type TripTriageState = "off" | "locked" | "quiet-period" | "idle" | "due" | "stuck";

/**
 * Cron, once per trip: whether this trip has work the routine should pick up. Nothing is fired here: the tick collects every
 * trip's answer and `fireRoutine` wakes the routine ONCE for all of them (roadmap 5.0), which then claims one trip at a time.
 */
export async function tripTriageState(env: Env, t = Date.now()): Promise<TripTriageState> {
  if (!canWake(env) || !tripAssistant(env)) return "off";
  const w = await waitingWork(t);
  if (w.locked) return "locked";
  if (w.stuck) return "stuck";
  // The trip's sites to search are due a look (worker/discovery.ts): at most daily, or when an owner changed the list.
  if (w.due || w.counts.discover) return "due";
  return w.quiet ? "quiet-period" : "idle";
}

/** What is waiting in THIS trip, as counts: the work queue's row (worker/agent.ts) and the cron's decision. Never content. */
export interface WaitingWork {
  /** Something changed and has been quiet for QUIET_MS (2 minutes). */
  due: boolean;
  /** Something changed less than QUIET_MS ago. */
  quiet: boolean;
  /** Items a run left in `triaging` over 2 hours ago. */
  stuck: boolean;
  /** A run holds this trip's lock. */
  locked: boolean;
  /** `discover`: 1 when the trip's sites to search are due a look (worker/discovery.ts), else 0. */
  counts: { ideas: number; emails: number; bookings: number; proposals: number; kickoff: number; discover: number };
  /** The oldest waiting idea, email or booking report. */
  oldest_at: string | null;
}

export async function waitingWork(t = Date.now()): Promise<WaitingWork> {
  const db = tripData();
  const [dirty, through, lockRaw, setup, kickoffDone, kickoffStage] = await Promise.all(
    ["triage_dirty_at", "triage_synced_through", "triage_lock", "setup", "kickoff_done_at", "kickoff_stage"].map((k) => getMeta(db, k)),
  );
  const [ideas, emails, bookings, proposals, stuck] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM backlog WHERE status IN ('new','triaging')").first<{ n: number; oldest: string | null }>(),
    // An email whose sender is unconfirmed waits for the owner, not for a run: counted, it would have every run claim the trip and find
    // nothing it may do. Its arrival still wakes one run (`triage_dirty_at`), which lists it for the owner.
    db.prepare("SELECT COUNT(*) AS n, MIN(received_at) AS oldest FROM inbound_emails WHERE synced_at IS NULL AND substr(COALESCE(body, ''), 1, ?) <> ?").bind(SENDER_UNCONFIRMED_MARK.length, SENDER_UNCONFIRMED_MARK).first<{ n: number; oldest: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM booking_reports WHERE synced_at IS NULL").first<{ n: number; oldest: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM proposal_outcomes WHERE outcome IS NOT NULL AND applied_at IS NULL").first<{ n: number }>(),
    // A run that died part-way leaves items in `triaging`; retry them after 2 hours.
    db.prepare("SELECT COUNT(*) AS n FROM backlog WHERE status='triaging' AND updated_at < ?").bind(new Date(t - 2 * 60 * 60_000).toISOString()).first<{ n: number }>(),
  ]);
  const pending = !!dirty && (!through || dirty > through);
  const discover = await discoverState(db, t);
  const oldest = [ideas?.oldest, emails?.oldest, bookings?.oldest].filter((x): x is string => !!x).sort()[0] ?? null;
  return {
    due: pending && t - Date.parse(dirty!) >= QUIET_MS,
    quiet: pending && t - Date.parse(dirty!) < QUIET_MS,
    stuck: !!stuck?.n,
    locked: lockLive(parseLock(lockRaw), t),
    // A trip made with the setup form waits for its first outline until the kickoff run (roadmap 5.7) marks it done.
    // Once the route sketches are with the owner it waits for their choice: a chosen sketch is a closed proposal (counted above).
    counts: { ideas: ideas?.n ?? 0, emails: emails?.n ?? 0, bookings: bookings?.n ?? 0, proposals: proposals?.n ?? 0, kickoff: kickoffWaiting(setup, kickoffDone, kickoffStage) ? 1 : 0, discover: discover.due ? 1 : 0 },
    oldest_at: oldest,
  };
}

const platformMeta = async (env: Env, key: string) => (await env.DB.prepare("SELECT value FROM platform_meta WHERE key=?").bind(key).first<{ value: string }>())?.value ?? null;
const platformMetaStmt = (env: Env, key: string, value: string) =>
  env.DB.prepare("INSERT INTO platform_meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, now());
/** A run was claimed: the routine is running, so the next fire needs no backoff. */
export const resetFireAttempts = (env: Env) => platformMetaStmt(env, "routine_fire_attempts", "0").run();

/** When the next fire is allowed (the gap after the last one, with its backoff), or null when it is allowed now. */
export async function nextFireAt(env: Env, t = Date.now()): Promise<number | null> {
  const [fired, attemptsRaw] = await Promise.all([platformMeta(env, "routine_fired_at"), platformMeta(env, "routine_fire_attempts")]);
  if (!fired) return null;
  const at = Date.parse(fired) + Math.min(MIN_GAP_MS * 2 ** Math.max(0, Number(attemptsRaw ?? 0) - 1), MAX_BACKOFF_MS);
  return at > t ? at : null;
}

/**
 * Cron, once per tick after every trip: wake the routine once if any trip is due, unless it was woken recently (backing off
 * while fires don't lead to a run). Returns what it did (for logs and tests).
 */
export async function fireRoutine(env: Env, states: readonly TripTriageState[], t = Date.now()): Promise<string> {
  const due = states.filter((s) => s === "due" || s === "stuck");
  const stuck = due.includes("stuck");
  // Only a nudge goes to the agent. It asks the work queue (GET /api/agent/queue) which trips are waiting and reads each one
  // through its own run, so nothing a traveler typed, and no trip, is named in the trigger.
  const wake = wakeRequest(env, stuck ? "Retry: some items have been stuck in triage for over 2 hours." : "New work is waiting in the queue.");
  if (!wake) return "off";
  if (!due.length) return "idle";
  const [fired, attemptsRaw] = await Promise.all([platformMeta(env, "routine_fired_at"), platformMeta(env, "routine_fire_attempts")]);
  const attempts = Number(attemptsRaw ?? 0);
  const gap = Math.min(MIN_GAP_MS * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
  if (fired && t - Date.parse(fired) < gap) return "waiting";
  // Claim this fire: only if nobody else moved `routine_fired_at` since it was read, so the cron and the write-wake (or two of
  // either) never both fire for one gap.
  const claim = await env.DB.prepare(
    `INSERT INTO platform_meta (key,value,updated_at) VALUES ('routine_fired_at',?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at WHERE platform_meta.value IS ?`,
  ).bind(new Date(t).toISOString(), now(), fired).run();
  if (!claim.meta.changes) return "waiting";
  await platformMetaStmt(env, "routine_fire_attempts", String(attempts + 1)).run();
  const res = await log.outbound(fireHost(wake.url), () => fetch(wake.url, wake.init), { target: "routine_fire" });
  if (!res.ok) {
    // The status is on the line; the answer's body is not logged (it could echo the request).
    log.error("triage.fire", `routine fire → ${res.status}`, { result: "fire_failed", stuck }, { status: res.status });
    return `fire-failed-${res.status}`;
  }
  log.info("triage.fire", { result: "fired", stuck }, { outcome: "ok" });
  return "fired";
}

/** Take this trip's lock for `run`: the lock, or null when another live run holds it. A retry by the same run keeps its start. */
export async function acquireLock(run: string, { quiet = false }: { quiet?: boolean } = {}): Promise<Lock | null> {
  const at = now();
  const staleBefore = new Date(Date.parse(at) - LOCK_MS).toISOString();
  // The conditional UPSERT is one SQLite statement, so concurrent requests cannot both acquire
  // an absent/expired lease. A retry from the same run is idempotent and preserves its start time.
  const acquired = await tripData()
    .prepare(
      `INSERT INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)
       ON CONFLICT(key) DO UPDATE SET
         value=CASE WHEN json_extract(meta.value,'$.run')=? THEN meta.value ELSE excluded.value END,
         updated_at=excluded.updated_at
       WHERE json_valid(meta.value)=0
          OR json_extract(meta.value,'$.run')=?
          OR COALESCE(json_extract(meta.value,'$.at'),'')<=?
       RETURNING value`,
    )
    .bind(JSON.stringify({ run, at }), at, run, run, staleBefore)
    .first<{ value: string }>();
  if (!acquired) return null;
  const lock = parseLock(acquired.value)!;
  // The Worker's own timer (worker/timer.ts) holds the lock too, but it is not a run: it leaves the run's start time and the routine's fire count alone.
  if (quiet) return lock;
  await tripData().batch([metaStmt(tripData(), "triage_started_at", lock.at), metaStmt(tripData(), "triage_fire_attempts", "0")]);
  return lock;
}

/** The live lock on this trip, or null. */
export const currentLock = async (t = Date.now()): Promise<Lock | null> => {
  const l = parseLock(await getMeta(tripData(), "triage_lock"));
  return lockLive(l, t) ? l : null;
};

/**
 * Let go of this trip's lock if `run` holds it. A finished run marks everything that arrived before it took the lock as seen; a
 * failed one only lets go, so what is waiting stays unseen and the cron starts another run (after its backoff).
 */
export async function releaseLock(run: string, failed: boolean): Promise<"not_held" | "failed" | "done"> {
  // Compare-and-delete prevents a stale run from unlocking a lease that another run acquired.
  const deleted = await tripData()
    .prepare("DELETE FROM meta WHERE key='triage_lock' AND json_extract(value,'$.run')=? RETURNING value")
    .bind(run)
    .first<{ value: string }>();
  const lock = parseLock(deleted?.value ?? null);
  if (!lock) return "not_held";
  // A run that lets go with the sites still due a look does not owe them again for a day. A failed run leaves them due ("its work stays waiting"): the cron's backoff, not the day, paces the next run.
  if (failed) return "failed";
  await noteDiscoverTried(tripData(), lock.at);
  await tripData().batch([metaStmt(tripData(), "triage_synced_through", lock.at), metaStmt(tripData(), "triage_finished_at", now())]);
  return "done";
}

// Strict: an unknown key (e.g. `items` for `backlog`) is a 400 naming it, not a silently empty ack (2026-10-12).
const ackBody = z.object({
  backlog: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        status: z.enum(BACKLOG_STATUSES),
        // Every link idea gets a real name and kind: what the place or video is, not "Link from Blair (instagram.com)".
        title: z.string().trim().min(1).max(200).optional(),
        type: z.enum(BACKLOG_TYPES).optional(),
        changeset_id: targetId.optional(),
        resolution_note: optText(5000),
        // Only on a `question`: who it is for (roadmap 5.20). Default `sharer`; the engine makes it `group` when the idea's author is no longer a traveler.
        question_for: z.enum(QUESTION_FOR).optional(),
      }).strict(),
    )
    .max(500)
    .optional(),
  bookings_synced: z.array(z.union([
    z.string().min(1).max(100),
    z.object({ id: z.string().min(1).max(100), version: z.number().int().min(0) }).strict(),
  ])).max(500).optional(),
  emails_synced: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        result: z.string().max(1000),
        target_id: targetId.optional(),
        // A booking confirmation becomes a booking in the app, made by whoever forwarded it (checked in the handler).
        booking: bookingFields.omit({ target_id: true }).partial().optional(),
        // One ticket, several items (a return flight): each extra item gets its own booking.
        more_bookings: z.array(bookingFields.partial().required({ target_id: true })).max(10).optional(),
        // How many tickets or guests the confirmation shows (issue #76). Checked against who each booking names, or, naming nobody,
        // against the item's expected party: a count alone never decides WHO is covered (worker/booking-parties.ts).
        ticket_count: z.number().int().min(1).max(50).optional(),
      }).strict(),
    )
    .max(200)
    .optional(),
  // Reordered days written into their day files (step 3f of triage-backlog).
  stop_orders_applied: appliedOrdersBody.optional(),
}).strict();

// /log-booking on the trip owner's computer: record a booking for a traveler, exactly as the app's "Report booking" does.
const triageBookingBody = z.object({ booking: bookingBody, user: z.string().trim().min(1).max(100) }).strict();
// /log-booking or triage: cancel or replace a booking for a traveler (e.g. a forwarded cancellation email).
// confirmation_ref: the number on the cancellation/rebooking email, checked against the booking ("none" if it has none).
const triageUser = z.object({ user: z.string().trim().min(1).max(100), confirmation_ref: z.string().trim().min(1).max(200) });
/** The traveler a triage call acts for (their id, or for one release their display name), or the refusal. */
const knownTraveler = (c: Ctx, user: string): PersonId | Response =>
  resolveMember(user, { travelersOnly: true }) ?? err(c, 400, `user must be one of the travelers (${rosterNow().members.filter((m) => m.role !== "follower").map((m) => m.name).join(", ")})`);

const lockBody = z.object({ run: z.string().min(1).max(200) }).strict();
/** `failed`: the run stopped before seeing everything (e.g. /triage/pending failed), so nothing counts as seen. */
const unlockBody = lockBody.extend({ failed: z.boolean().optional() });

/** The ideas matching `where`, oldest first, with the creator by name. */
const ideas = async (db: D1Database, where: string) => namedRows(await all<Record<string, unknown>>(db, `SELECT * FROM backlog WHERE ${where} ORDER BY created_at ASC`), { created_by_id: "created_by" }) as unknown as BacklogItem[];

/**
 * Part of an UPDATE that gives an idea a new title (two binds, both the new title or null). An idea's title is
 * often the only place its words are stored (the form sends short text as the title, with no body), so the old
 * title moves to the empty body before it is replaced. A title the link's own page gave is not anyone's words
 * and is not kept. SQLite reads every column on the right as it was before the UPDATE, so the order is free.
 */
const KEEP_TYPED_TITLE = "body=CASE WHEN ? IS NOT NULL AND ?<>title AND body IS NULL AND title IS NOT preview_title THEN title ELSE body END";

/**
 * The statement that gives an idea its new status: what `POST /triage/ack` does for one `backlog` entry, and the timer
 * (worker/timer-proposals.ts). The same question again (already a question, same words: a replayed ack) keeps its audience and its
 * time, so an answer already given still counts as an answer.
 */
export function backlogAckStatement(
  db: D1Database,
  b: { id: string; status: string; changeset_id?: string; resolution_note?: string; title?: string; type?: string },
  ts: string,
  questionFor: string | null,
): D1PreparedStatement {
  const same = "(?='question' AND status='question' AND COALESCE(?,resolution_note) IS resolution_note)";
  return db
    .prepare(
      `UPDATE backlog SET status=?, changeset_id=COALESCE(?,changeset_id), resolution_note=COALESCE(?,resolution_note), resolution_note_by_id=CASE WHEN ? IS NOT NULL THEN 'triage' ELSE resolution_note_by_id END, ${KEEP_TYPED_TITLE}, title=COALESCE(?,title), type=COALESCE(?,type), question_for=CASE WHEN ${same} THEN question_for ELSE ? END, updated_at=CASE WHEN ${same} THEN updated_at ELSE ? END WHERE id=?`,
    )
    .bind(b.status, b.changeset_id ?? null, b.resolution_note ?? null, b.resolution_note ?? null, b.title ?? null, b.title ?? null, b.title ?? null, b.type ?? null, b.status, b.resolution_note ?? null, questionFor, b.status, b.resolution_note ?? null, ts, b.id);
}

/** The statement that marks one booking report as seen by triage at its `version` (a later edit leaves it waiting). */
export const bookingSyncedStatement = (db: D1Database, id: string, version: number, ts: string): D1PreparedStatement =>
  db.prepare("UPDATE booking_reports SET synced_at=COALESCE(synced_at, ?) WHERE id=? AND version=?").bind(ts, id, version);

export function registerTriageRoutes(app: App) {
  // ---------- the trip's resources: links and files given for planning (roadmap 5.6, worker/resources.ts) ----------
  app.get("/triage/resources", triageResources);
  app.get("/triage/resources/:id/file", triageResourceFile);
  // ---------- the trip's sites to search: what is due, the rules for a found option, and the run's report (worker/discovery.ts) ----------
  registerDiscoveryRoutes(app, async () => (await currentLock())?.run ?? null);

  // ---------- triage ----------
  app.get("/triage/pending", async (c) => {
    const db = tripData();
    const [backlog, questions, local_videos, needs_owner, bookings, emails, approvals, comments, through] = await Promise.all([
      ideas(db, "status IN ('new','triaging')"),
      ideas(db, "status='question'"),
      ideas(db, "status='needs-local'"),
      ideas(db, "status='needs-owner'"),
      all<Row>(db, "SELECT * FROM booking_reports WHERE synced_at IS NULL ORDER BY created_at ASC"),
      all<Row>(db, "SELECT * FROM inbound_emails WHERE synced_at IS NULL ORDER BY received_at ASC"),
      approvalRows(db, " ORDER BY created_at ASC"),
      commentRows(db),
      getMeta(db, "triage_synced_through"),
    ]);
    const files = (await all<Row>(db, ATTACHMENT_COLS + " WHERE email_id IS NOT NULL AND target_id IS NULL")).map(attachmentOut);
    // Fails soft: a preview ahead of migration 0030 still triages everything else.
    const stop_edits = await pendingStopEdits(db);
    const stop_reviews = await pendingStopReviews(db);
    const stop_places = await pendingStopPlaces(db);
    const stop_orders = await pendingStopOrders(db).catch((e) => (log.warn("db.read_degraded", { part: "triage_stop_orders" }, { err: e }), []));
    const withFiles = emails.map(emailOut).map((e) => ({ ...e, files: files.filter((f) => f.email_id === e.id) }));
    // Comments posted since triage last touched a waiting item: usually the answer to its question.
    const replies = (b: BacklogItem) => comments.filter((x) => x.target_id === b.id && x.created_at > b.updated_at);
    return c.json({
      backlog: backlog.map((b) => ({ ...b, replies: replies(b) })),
      questions: questions.map((b) => ({ ...b, replies: replies(b) })),
      // Videos the cloud couldn't download: /process-videos on the trip owner's computer picks these up.
      local_videos: local_videos.map((b) => ({ ...b, replies: replies(b) })),
      needs_owner: needs_owner.map((b) => ({ ...b, replies: replies(b) })),
      // New or edited bookings triage hasn't looked at yet (to line the day plans up with booked times).
      // The booking itself is already final in D1: nothing is copied into the repo.
      bookings: bookings.filter((b) => (b.status ?? "active") === "active").map(bookingOut),
      // Bookings cancelled or replaced since triage last looked: take them out of the plan (ack them in bookings_synced).
      cancelled_bookings: bookings.filter((b) => (b.status ?? "active") !== "active").map(bookingOut),
      emails: withFiles,
      approvals,
      comments,
      // Comments since the last finished run, to fold facts people noted on cards into the plan.
      new_comments: through ? comments.filter((x) => x.created_at > through) : comments,
      // Days the travelers dragged into a new order: write each into its day file (step 3f), then ack it in stop_orders_applied.
      stop_orders,
      // Stops changed on the day (C1) whose day is over: fold each into its day file (step 3g), then POST /triage/stop-edits/applied.
      stop_edits,
      // Edits that put a stop on a day after tomorrow, not yet reviewed (step 3h): judge each, then POST /triage/stop-edits/reviewed.
      stop_reviews,
      // Events added with a typed address and no place yet (references/days.md): make each a place, then POST /triage/stop-edits/placed.
      stop_places,
      // Who travelers said an item is for before it was booked (issue #76): a booking email for one of these is matched against this
      // party, not everyone. No entry = everyone the item is for. Ids, with the names the confirmation will show.
      booking_parties: await triageParties(db),
      // Photos a traveler asked to have replaced (or found, where there is none): references/photos.md, then POST /triage/photo-requests/closed.
      photo_requests: await pendingPhotoRequests(db),
      // A new key here needs its place in src/shared/triage-pending.ts, which makes the triage skill say what a run does with it.
    } satisfies Record<PendingKey, unknown>);
  });

  // Give an idea a real name and kind without changing its status (the ack does the same alongside a status).
  app.patch("/triage/backlog/:id", async (c) => {
    const [d, bad] = await parse(c, z.object({ title: z.string().trim().min(1).max(200).optional(), type: z.enum(BACKLOG_TYPES).optional() }).strict());
    if (bad) return bad;
    if (!d.title && !d.type) return err(c, 400, "Send a title, a type or both");
    const r = await tripData().prepare(`UPDATE backlog SET ${KEEP_TYPED_TITLE}, title=COALESCE(?,title), type=COALESCE(?,type), updated_at=? WHERE id=?`)
      .bind(d.title ?? null, d.title ?? null, d.title ?? null, d.type ?? null, now(), c.req.param("id"))
      .run();
    if (!r.meta.changes) return err(c, 404, "Not found");
    return c.json(await tripData().prepare("SELECT * FROM backlog WHERE id=?").bind(c.req.param("id")).first<BacklogItem>());
  });

  app.post("/triage/ack", async (c) => {
    const [d, bad] = await parse(c, ackBody);
    if (bad) return bad;
    const emailBookings = new Map<string, BookingInput[]>();
    for (const email of d.emails_synced ?? []) {
      if ((email.booking || email.more_bookings?.length) && !email.target_id) return err(c, 400, `emails_synced ${email.id}: a booking needs the item's target_id`);
      if (!email.target_id) continue;
      const unknown = await requireKnownTarget(c, email.target_id, "items");
      if (unknown) return unknown;
      if (email.more_bookings?.length && !email.booking) return err(c, 400, `emails_synced ${email.id}: more_bookings needs a booking for target_id first`);
      if (!email.booking) continue;
      const all = [{ ...email.booking, target_id: email.target_id }, ...(email.more_bookings ?? [])];
      const list: BookingInput[] = [];
      for (const [i, raw] of all.entries()) {
        if (i > 0) {
          const unknownMore = await requireKnownTarget(c, raw.target_id, "items");
          if (unknownMore) return unknownMore;
        }
        const checked = bookingBody.safeParse(raw);
        const where = i ? `more_bookings[${i - 1}]` : "booking";
        if (!checked.success) return err(c, 400, `emails_synced ${email.id} ${where}: ${checked.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
        const badPayer = paidByError(c.env, checked.data);
        if (badPayer) return err(c, 400, `emails_synced ${email.id} ${where}: ${badPayer}`);
        const badDue = await dueOnError(c, checked.data);
        if (badDue) return err(c, 400, `emails_synced ${email.id} ${where}: ${badDue}`);
        const settled = await settleEmailCoverage(c, checked.data, email.ticket_count);
        if ("error" in settled) return err(c, 400, `emails_synced ${email.id} ${where}: ${settled.error}`);
        list.push(settled.booking);
      }
      emailBookings.set(email.id, list);
    }
    const ts = now();
    const stmts: D1PreparedStatement[] = [];
    const backlogAcks: { id: string; at: number }[] = [];
    const travelers = new Set<string>(travelerIds());
    for (const b of d.backlog ?? []) {
      if (b.question_for && b.status !== "question") return err(c, 400, `backlog ${b.id}: question_for only goes with status "question"`);
    }
    // Who added each idea we are asking about, in one read: an ask the triage run leaves to the default (`sharer`) needs it, one that says `group` does not.
    const askedIds = (d.backlog ?? []).filter((b) => b.status === "question" && b.question_for !== "group").map((b) => b.id);
    const authors = new Map<string, string>();
    if (askedIds.length) for (const r of await all<{ id: string; created_by_id: string }>(tripData(), `SELECT id, created_by_id FROM backlog WHERE id IN (${askedIds.map(() => "?").join(",")})`, ...askedIds)) authors.set(r.id, r.created_by_id);
    for (const b of d.backlog ?? []) {
      // A question is for whoever added the idea unless triage says the group; with no one to ask (they left, or follow only), the group.
      let questionFor: string | null = null;
      if (b.status === "question") {
        const author = authors.get(b.id);
        questionFor = b.question_for === "group" || (author && !travelers.has(author)) ? "group" : "sharer";
      }
      backlogAcks.push({ id: b.id, at: stmts.length });
      stmts.push(backlogAckStatement(tripData(), b, ts, questionFor));
    }
    const bookingAcks: { id: string; version: number; at: number }[] = [];
    for (const ack of d.bookings_synced ?? []) {
      // An old id-only ack saw at most the original version. A stale run must not consume edits.
      // Re-acking the same version again is a no-op that still counts as matched (synced_at is kept).
      const a = { id: typeof ack === "string" ? ack : ack.id, version: typeof ack === "string" ? 0 : ack.version, at: stmts.length };
      bookingAcks.push(a);
      stmts.push(bookingSyncedStatement(tripData(), a.id, a.version, ts));
    }
    const emailAcks: { id: string; at: number }[] = [];
    // An email an owner finished by hand while this run held the trip (roadmap G.11) stays as they left it: no booking, no result, no
    // filed tickets. Each statement asks that itself, in one batch, so it holds whenever the owner's tap lands.
    for (const e of d.emails_synced ?? []) {
      const bookings = emailBookings.get(e.id);
      if (bookings) {
        // Only an email that hasn't been logged yet makes bookings, so acking the same file twice can't duplicate them.
        const email = await tripData().prepare("SELECT user_id FROM inbound_emails WHERE id=? AND synced_at IS NULL").bind(e.id).first<{ user_id: string }>();
        if (email)
          for (const booking of bookings) {
            const { b, stmt } = await prepareBooking(c.env, booking, asPersonId(email.user_id), { waitingEmail: e.id });
            stmts.push(stmt, tripData().prepare("UPDATE booking_reports SET synced_at=? WHERE id=?").bind(ts, b.id));
          }
      }
      // Logged: drop the email body, keep only the subject and what was done with it.
      emailAcks.push({ id: e.id, at: stmts.length });
      stmts.push(tripData().prepare("UPDATE inbound_emails SET synced_at=?, result=?, body=NULL, target_id=COALESCE(?,target_id) WHERE id=? AND finished_by_hand IS NULL").bind(ts, e.result, e.target_id ?? null, e.id));
      // The tickets stay: file them under the booked item so they show on its card.
      if (e.target_id) stmts.push(tripData().prepare("UPDATE attachments SET target_id=?1 WHERE email_id=?2 AND target_id IS NULL AND NOT EXISTS (SELECT 1 FROM inbound_emails WHERE id=?2 AND finished_by_hand IS NOT NULL)").bind(e.target_id, e.id));
    }
    const orderAcks: { date: string; at: number }[] = [];
    for (const a of d.stop_orders_applied ?? []) {
      orderAcks.push({ date: a.date, at: stmts.length });
      stmts.push(...appliedOrderStmts(tripData(), [a], ts));
    }
    const results = stmts.length ? await tripData().batch(stmts) : [];
    // Acks that matched no booking at that version (edited or cancelled since triage read it, or a wrong id):
    // triage re-reads the booking's current version, reviews it and acks that version.
    const bookings_unmatched = bookingAcks.filter((a) => !results[a.at]?.meta.changes).map(({ id, version }) => ({ id, version }));
    // Backlog ids that matched no item (a typo or a wrong id): the item is still waiting.
    const backlog_unmatched = backlogAcks.filter((a) => !results[a.at]?.meta.changes).map((a) => a.id);
    // Emails that matched nothing: an owner finished it by hand meanwhile, or a wrong id. Nothing of it was recorded.
    const emails_unmatched = emailAcks.filter((a) => !results[a.at]?.meta.changes).map((a) => a.id);
    // Orders that matched nothing: someone moved a stop again after triage read it (or a wrong date). Triage re-reads it next run.
    const stop_orders_unmatched = orderAcks.filter((a) => !results[a.at]?.meta.changes).map((a) => a.date);
    // What this ack changed, so the run can see a count it didn't expect (0 items after closing one).
    const counts = {
      backlog: backlogAcks.length - backlog_unmatched.length,
      bookings: bookingAcks.length - bookings_unmatched.length,
      emails: emailAcks.length - emails_unmatched.length,
      stop_orders: orderAcks.length - stop_orders_unmatched.length,
    };
    c.executionCtx.waitUntil(notifyAckedIdeas(c.env, backlogAcks.filter((a) => results[a.at]?.meta.changes).map((a) => a.id)));
    return c.json({ ok: true, counts, bookings_unmatched, backlog_unmatched, emails_unmatched, stop_orders_unmatched });
  });

  // Every vote (★ first choice = 2, up = 1, down = -1), so triage can see what people starred in the app.
  app.get("/triage/votes", async (c) => {
    const votes = namedRows(await all<Record<string, unknown>>(tripData(), "SELECT target_id, user_id, value, updated_at FROM votes ORDER BY updated_at ASC"), { user_id: "user" }) as unknown as Vote[];
    return c.json({ votes });
  });

  // Every booking, newest last: the skills read what's booked from here (D1 is the only copy).
  app.get("/triage/bookings", async (c) => {
    // Active bookings only, unless ?all=1 asks for the history too (cancelled and replaced ones, with their status).
    const history = c.req.query("all") === "1";
    const rows = await all<Row>(tripData(), `SELECT * FROM booking_reports ${history ? "" : "WHERE status='active' "}ORDER BY created_at ASC`);
    return c.json({ bookings: rows.map(bookingOut), booking_parties: await triageParties(tripData()) });
  });

  app.post("/triage/bookings", async (c) => {
    const [d, bad] = await parse(c, triageBookingBody);
    if (bad) return bad;
    const who = knownTraveler(c, d.user);
    if (who instanceof Response) return who;
    const unknown = await requireKnownTarget(c, d.booking.target_id, "items");
    if (unknown) return unknown;
    const ts = now();
    const settled = await settleEmailCoverage(c, d.booking);
    if ("error" in settled) return err(c, 400, settled.error);
    // Triage itself recorded it, so it's already seen.
    const out = await insertBooking(c, settled.booking, who, { extra: (b) => [tripData().prepare("UPDATE booking_reports SET synced_at=? WHERE id=?").bind(ts, b.id)] });
    if (out instanceof Response) return out;
    return c.json(out.fresh ? { ...out.b, synced_at: ts } : out.b, out.fresh ? 201 : 200);
  });

  app.post("/triage/bookings/:id/cancel", async (c) => {
    const [d, bad] = await parse(c, statusNote.extend(triageUser.shape).strict());
    if (bad) return bad;
    const who = knownTraveler(c, d.user);
    if (who instanceof Response) return who;
    return cancelBooking(c, c.req.param("id"), d.note, who, { trusted: true, matchRef: d.confirmation_ref });
  });

  app.post("/triage/bookings/:id/supersede", async (c) => {
    const [d, bad] = await parse(c, supersedeBody.extend(triageUser.shape).strict());
    if (bad) return bad;
    const who = knownTraveler(c, d.user);
    if (who instanceof Response) return who;
    return supersedeBooking(c, c.req.param("id"), d, who, undefined, { trusted: true, matchRef: d.confirmation_ref });
  });

  // One triage run at a time (cloud routine or the trip owner's laptop). A lock older than an hour is treated as dead.
  // A run token (worker/agent.ts) holds its run's lock already, and may only name its own run here.
  app.post("/triage/lock", async (c) => {
    const [d, bad] = await parse(c, lockBody);
    if (bad) return bad;
    if (!ownRun(c, d.run)) return err(c, 403, "A run token can only take its own run's lock");
    const lock = await acquireLock(d.run);
    if (!lock) {
      const held = parseLock(await getMeta(tripData(), "triage_lock"));
      return c.json({ error: `Another triage run is in progress (${held?.run ?? "unknown"}, since ${held?.at ?? "unknown"})` }, 409);
    }
    return c.json({ ok: true, at: lock.at });
  });

  app.post("/triage/unlock", async (c) => {
    const [d, bad] = await parse(c, unlockBody);
    if (bad) return bad;
    if (!ownRun(c, d.run)) return err(c, 403, "A run token can only release its own run");
    const out = await releaseLock(d.run, !!d.failed);
    // Releasing the lock ends the run: its token is refused from now on (worker/agent.ts).
    if (out !== "not_held") await revokeRun(c.env, d.run);
    if (out === "not_held") return c.json({ ok: true, note: "not held" });
    return c.json(out === "failed" ? { ok: true, failed: true } : { ok: true });
  });
}
