/**
 * The Worker's own timer for the routine's fixed-rule jobs (roadmap O.10a to O.10c, docs/development/architecture.md section 9): work with no judgment
 * in it, which the routine used to do, so a trip keeps moving when no routine runs. One trip's part of the 5-minute tick (`timerTick`,
 * called from worker/index.ts inside that trip's context, before the step that asks whether the routine is needed).
 *
 * The rules every job keeps:
 *  - It does what the routine's skill says for that case (`.claude/skills/trip-triage/references/`), through the functions the Trip
 *    API's routes use: the same plan writes (`putRow`), the same publish, the same acks. Where the skill has a judgment exception, the case
 *    is left waiting for the routine, and the job's file says which.
 *  - A trip whose lock a run holds is left alone, and the timer holds the lock itself while it works, so a routine never claims the trip
 *    halfway through (a quiet lock: the run's start time and the routine's fire count are not touched).
 *  - A bounded number per trip per tick (`PER_TICK`), and nothing at all when there is nothing waiting: a quiet tick reads the trip's own
 *    database once (one batch), and not the shared D1, whose per-tick budget is worker/d1-budget.ts.
 *  - A job that changes the plan works in the draft only when the draft is its own to work in (`openDraft`: nobody else's unpublished work),
 *    keeps only changes that leave it passing every check, stores them in one batch with what they settle (fenced on everything it read:
 *    nothing is stored when any of it moved meanwhile), and publishes them (guarded).
 *  - A person can see it was the app: its plan writes carry the word `triage` (the assistant, shown as such) and a run id that starts with
 *    `timer-` (`plan_changes.triage_run`), and an idea it closes carries `triage` as the one who wrote its sentence.
 *  - Logged as `timer.*` events: counts only.
 */
import { shiftNow, tripToday } from "../src/shared/deadline";
import type { StopEdit } from "../src/shared/stop-edits";
import { now, setMeta } from "./db";
import type { Env } from "./env";
import { log } from "./log";
import { DRAFT_GENERATION, fenced, isFenceRefusal } from "./plan/store";
import { appliedStopEditStatements, READ_COLS, stopEditOut } from "./stop-edits";
import { BOOKINGS_HELD, type BookingPlan, type BookingRow, bookingKey, bookingsHeld, bookingsSql, planBookings, plausible } from "./timer-bookings";
import { editStatements, type OpenDraft, openDraft, passes, publishRun, withEdits } from "./timer-plan";
import { closeProposals, type Outcome, OUTCOMES_SQL, proposalCloses } from "./timer-proposals";
import { ACTIVE_DAYS_SQL, DAYS_SETTLED, planStops, readHorizon, retiredOutcomesStatement, STOP_EDITS_HELD, routineDaysSql, settleCutoff, settledEdits, type StopPlan, stopEditsSql } from "./timer-stops";
import { timerWord } from "./timer-words";
import { acquireLock, bookingSyncedStatement, releaseLock } from "./triage";
import { tripData } from "./trip-context";

/** What one trip gets done in one tick, per job. (Proposals: the SQL's own limit, `OUTCOMES_SQL`.) */
export const PER_TICK = { bookings: 5, stopDays: 3 } as const;

/** What one trip's database holds that a timer job may do, read in ONE round trip: a quiet tick costs one read of the trip's own database. */
interface Work {
  outcomes: Outcome[];
  /** The waiting bookings the timer could line up and has not already left for the routine (it looks at a booking again when it is edited). */
  bookings: BookingRow[];
  /** The `bookingKey`s of waiting bookings it cannot line up at all (one covering only part of the party): left for the routine at once. */
  implausible: string[];
  /** Every `bookingKey` the timer left, as stored. */
  leftBookings: string[];
  /** The stop edits of days that are over and settled (`settledEdits`) and not in a day file, that the timer has not already left for the routine. */
  stops: StopEdit[];
  /** Where the read of them stopped (`readHorizon`): a group with a day on or after it waits for a later tick. */
  stopsHorizon: string | null;
  /** The ids of the edits the timer left, as stored. */
  leftStops: string[];
  /** Days that wait for the routine (`routineDaysSql`): an order not written yet, or an edit the timer left. */
  routineDays: Set<string>;
}
const LEFT_BOOKINGS = "timer_left_bookings";
const LEFT_STOPS = "timer_left_stops";
const list = (v: unknown): string[] => {
  try {
    const a = JSON.parse(String(v ?? "[]")) as unknown;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // unreadable: none left
  }
};
async function readWork(db: D1Database, today: string): Promise<Work> {
  // What the timer left for the routine is filtered out in SQL, before each read's limit: it never takes the places of work it can do.
  const [outcomes, bookings, left, edits, orders, active] = await db.batch([
    db.prepare(OUTCOMES_SQL),
    db.prepare(bookingsSql(LEFT_BOOKINGS)),
    db.prepare("SELECT key, value FROM meta WHERE key IN (?, ?)").bind(LEFT_BOOKINGS, LEFT_STOPS),
    db.prepare(stopEditsSql(READ_COLS, LEFT_STOPS)).bind(today, today),
    db.prepare(routineDaysSql(LEFT_STOPS)),
    db.prepare(ACTIVE_DAYS_SQL).bind(settleCutoff(shiftNow())),
  ]);
  const meta = new Map((left.results as { key: string; value: string }[]).map((r) => [r.key, r.value]));
  const waiting = bookings.results as unknown as BookingRow[];
  const stops = (edits.results as Record<string, unknown>[]).map(stopEditOut);
  return {
    outcomes: outcomes.results as unknown as Outcome[],
    bookings: waiting.filter(plausible),
    implausible: waiting.filter((b) => !plausible(b)).map(bookingKey),
    leftBookings: list(meta.get(LEFT_BOOKINGS)),
    stops: settledEdits(stops, new Set((active.results as { date: string }[]).map((r) => r.date))),
    stopsHorizon: readHorizon(stops),
    leftStops: list(meta.get(LEFT_STOPS)),
    routineDays: new Set((orders.results as { date: string }[]).map((r) => r.date)),
  };
}

/** Adds keys to one of the lists of work left for the routine (the newest `cap` kept). Returns the list as stored. */
async function leave(key: string, before: readonly string[], add: readonly string[], cap: number): Promise<string[]> {
  if (!add.length) return [...before];
  const next = [...before, ...add].slice(-cap);
  await setMeta(tripData(), key, JSON.stringify(next));
  return next;
}

/** The run id the timer holds a trip's lock under. */
export const timerRunId = (): string => `timer-${crypto.randomUUID().slice(0, 8)}`;

/** Runs `fn` holding the trip's lock; null (and nothing run) when a run holds it. The lock is always let go again, with nothing marked as seen. */
async function holdingLock<T>(fn: (run: string) => Promise<T>): Promise<T | null> {
  const run = timerRunId();
  const lock = await acquireLock(run, { quiet: true });
  if (!lock) {
    log.info("timer.skipped", { reason: "locked" });
    return null;
  }
  try {
    return await fn(run);
  } finally {
    await releaseLock(run, true).catch((e) => log.warn("agent.run_refused", { reason: "release_failed" }, { err: e }));
  }
}

/**
 * Stores the plan jobs' work in ONE batch: the plan changes (as the assistant, under the timer's run), the stop edits marked applied, the
 * Went / Skip marks the fold leaves with no stop let go and the rest carried to the keys that changed, and the bookings marked done. It is
 * fenced, so it is stored only if, when it runs, the draft is still at the generation the jobs read, every booking is still the one read
 * (active, not done, the same version), every edit still waits (not undone, not applied) and nobody has touched the folded days. Anything that moved after the read (a booking
 * cancelled, an edit undone, a person's edit of the draft) stores nothing at all: the next tick reads it again and does what is right then.
 *
 * "changed": nothing stored, for the next tick. "failed": nothing stored, and it never will be (a row refused, a mark that cannot move):
 * the caller leaves the work for the routine. Otherwise how many plan rows it changed.
 */
async function commitPlanJobs(env: Env, run: string, open: OpenDraft, bookings: BookingPlan, stops: StopPlan): Promise<number | "changed" | "failed"> {
  const db = tripData();
  const at = now();
  const plan = await editStatements(env, [...bookings.edits, ...stops.edits], run, at);
  if (!plan) return "changed";
  const ids = stops.applied.map((e) => e.id);
  const settles = [
    ...appliedStopEditStatements(db, ids, {}, at),
    ...(stops.dates.length ? [retiredOutcomesStatement(db, stops.dates, stops.kept)] : []),
    ...appliedStopEditStatements(db, [], stops.renames, at),
    ...bookings.rows.map((b) => bookingSyncedStatement(db, b.id, b.version, at)),
  ];
  const held = `${DRAFT_GENERATION} = ? AND ${BOOKINGS_HELD} AND ${STOP_EDITS_HELD} AND ${DAYS_SETTLED}`;
  try {
    await db.batch(fenced(db, held, [open.generation, bookingsHeld(bookings.rows), JSON.stringify(ids), settleCutoff(shiftNow()), JSON.stringify(stops.dates)], [...plan.statements, ...settles]));
    return plan.rows;
  } catch (e) {
    if (isFenceRefusal(e)) return "changed";
    log.error("db.write_failed", e, { part: "timer_jobs" });
    return "failed";
  }
}

/**
 * The plan jobs, in the draft: lines the plan up with waiting bookings and folds the group's edits of finished days in. Returns how many it
 * settled (bookings and edits).
 *
 * The changes and what they settle are stored together or not at all (`commitPlanJobs`), then published. A publish that fails loses
 * nothing: the draft holds the changes, the overlay the edits made stays on their days until a plan built after them is published
 * (`editApplies`), and an edit is never folded in twice; the draft waits for review like any work the routine could not publish.
 */
async function planJobs(env: Env, run: string, work: Work): Promise<number> {
  const open = await openDraft(env);
  if (typeof open === "string") {
    log.info("timer.skipped", { reason: open });
    return 0;
  }
  const today = tripToday();
  const bookings = await planBookings(env, open, work.bookings, today, PER_TICK.bookings);
  const afterBookings = withEdits(open.source, bookings.edits) ?? open.source;
  const stops = await planStops(afterBookings, work.stops, work.routineDays, today, PER_TICK.stopDays, (s) => passes(env, s), work.stopsHorizon);

  // What it looked at and cannot do stays for the routine, and is not looked at again until a booking is edited: a quiet tick builds nothing.
  const lined = new Set(bookings.rows.map(bookingKey));
  const skippedBookings = work.bookings.filter((b) => !lined.has(bookingKey(b)) && bookings.examined.has(bookingKey(b))).map(bookingKey);
  const leftBookings = await leave(LEFT_BOOKINGS, work.leftBookings, skippedBookings, 200);
  const leftStops = await leave(LEFT_STOPS, work.leftStops, [...stops.examined], 400);
  if (!bookings.rows.length && !stops.applied.length) return 0;

  const rows = await commitPlanJobs(env, run, open, bookings, stops);
  if (rows === "changed") {
    log.info("timer.skipped", { reason: "changed" });
    return 0;
  }
  if (rows === "failed") {
    await leave(LEFT_BOOKINGS, leftBookings, bookings.rows.map(bookingKey), 200);
    await leave(LEFT_STOPS, leftStops, stops.applied.map((e) => e.id), 400);
    return 0;
  }
  let published = false;
  if (rows > 0) {
    const summary = [bookings.edits.length ? timerWord("bookingsSummary") : "", stops.edits.length ? timerWord("daysSummary") : ""].filter(Boolean).join("; ");
    published = await publishRun(env, open, run, summary);
  }
  if (stops.applied.length) log.info("timer.done", { job: "stops", n: stops.applied.length, published });
  if (bookings.rows.length) log.info("timer.done", { job: "bookings", n: bookings.rows.length, published });
  return stops.applied.length + bookings.rows.length;
}

/**
 * One trip's timer step. Returns how many things it did (the cron step's count). `afterRead`: for tests only, run between the read of the
 * waiting work and the work itself (where a person's change can land).
 */
export async function timerTick(env: Env, { afterRead }: { afterRead?: () => Promise<void> } = {}): Promise<number> {
  const work = await readWork(tripData(), tripToday());
  const closes = await proposalCloses(tripData(), work.outcomes);
  if (!closes.length && !work.bookings.length && !work.stops.length && !work.implausible.length) return 0;
  await afterRead?.();
  return (
    (await holdingLock(async (run) => {
      let n = 0;
      if (closes.length) {
        const closed = await closeProposals(env, closes);
        if (closed) log.info("timer.done", { job: "proposals", n: closed, published: false });
        n += closed;
      }
      work.leftBookings = await leave(LEFT_BOOKINGS, work.leftBookings, work.implausible, 200);
      if (work.bookings.length || work.stops.length) n += await planJobs(env, run, work);
      return n;
    })) ?? 0
  );
}
