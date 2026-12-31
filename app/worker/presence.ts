/**
 * Family presence (F2): what actually happened, as against what the plan said. A traveler checks in with one tap
 * (POST /checkins, travelers only: userAuth refuses family), and family read a small public slice
 * (GET /presence): check-ins and the Went/Skipped marks, by stop key and time. Nothing else crosses over:
 * no `set_by`, no coordinates, no names beyond the travelers' first names.
 */
import { emptyOn, type Read } from "./reads";
import { z } from "zod";
import { CHECKIN_NOTE_MAX, type CheckIn, type FamilyCheckIn, type FamilyOutcome, type FamilyPresence } from "../src/shared/api";
import { STOP_KEY } from "../src/shared/stops";
import { all, now } from "./db";
import type { App } from "./env";
import { nameOf, resolveMember } from "./people";
import { err, parse } from "./http";
import { commit, commitIfChanged, operation } from "./idempotency";
import { log } from "./log";
import { servedFamilyPlan } from "./assets";
import { servedStopKeys } from "../src/shared/family-plan";
import { tripData } from "./trip-context";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Two decimal numbers side by side read as a location: a check-in note never carries one. */
const COORDINATES = /-?\d{1,3}\.\d{3,}\s*[,;/ ]\s*-?\d{1,3}\.\d{3,}/;
const note = z
  .string()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are stripped on purpose
  .transform((s) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
  .pipe(z.string().max(CHECKIN_NOTE_MAX, `note: at most ${CHECKIN_NOTE_MAX} characters`).refine((s) => !COORDINATES.test(s), "note: leave out coordinates"));
const body = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "not an id"),
    date: z.string().regex(DATE, "not a date"),
    stop_key: z.string().regex(STOP_KEY, "not a stop key").nullish(),
    note: note.nullish(),
    travelers: z.array(z.string().min(1).max(40)).min(1).max(6).optional(),
  })
  .strict();

interface Raw {
  id: string;
  at: string;
  user_id: string;
  date: string;
  stop_key: string | null;
  note: string | null;
  traveler_ids: string;
}
const COLS = "id,at,user_id,date,stop_key,note,traveler_ids";
const parseNames = (s: string): string[] => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
/** A check-in as the app reads it: who tapped and who it covers, by display name. */
const out = (r: Raw): CheckIn => {
  const { user_id, traveler_ids, ...rest } = r;
  return { ...rest, user: nameOf(user_id), travelers: parseNames(traveler_ids).map((id) => nameOf(id)) };
};
const RECENT_DAYS = 14;
/** What family read (and the Keepsake draws on) reaches back over the whole trip and well past it. */
const KEEPSAKE_DAYS = 180;
/** At most this many check-ins and this many Went/Skipped marks per answer (the whole trip is well under it). */
const PRESENCE_ROWS = 500;
const since = (days = RECENT_DAYS) => new Date(Date.now() - days * 86_400_000).toISOString();

/** For /api/state (travelers). Fails soft, so a preview ahead of migration 0038 still loads. */
export const checkinRead = (db: D1Database): Read<{ checkins: CheckIn[] }> => ({
  stmts: [db.prepare(`SELECT ${COLS} FROM checkins WHERE at>? ORDER BY at ASC LIMIT 300`).bind(since())],
  out: ([rows]) => ({ checkins: (rows as unknown as Raw[]).map(out) }),
  failed: emptyOn("presence", { checkins: [] }),
});

export function registerPresenceRoutes(app: App) {
  app.post("/checkins", operation(), async (c) => {
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    if (d.stop_key && !d.stop_key.startsWith(`${d.date}~`)) return err(c, 400, "stop_key: not a stop of that day");
    // Who it covers: ids, or display names from an app build that predates ids. Only travelers can check in.
    const who = (d.travelers ?? [c.get("userId")]).map((n) => resolveMember(n, { travelersOnly: true }));
    if (who.some((x) => !x)) return err(c, 400, "travelers: only the travelers can check in");
    const raw: Raw = { id: d.id, at: now(), user_id: c.get("userId"), date: d.date, stop_key: d.stop_key ?? null, note: d.note || null, traveler_ids: JSON.stringify([...new Set(who)]) };
    const insert = tripData().prepare(`INSERT OR IGNORE INTO checkins (${COLS}) VALUES (?,?,?,?,?,?,?)`).bind(raw.id, raw.at, raw.user_id, raw.date, raw.stop_key, raw.note, raw.traveler_ids);
    const done = await commitIfChanged(c, [insert], { status: 200, body: out(raw) });
    if (done.kind !== "unchanged") return done.response;
    // The phone picks the id, so a retry or a second tap with the same id is the same check-in: answered as it is stored.
    const row = await tripData().prepare(`SELECT ${COLS} FROM checkins WHERE id=?`).bind(d.id).first<Raw>();
    return c.json(row ? out(row) : null);
  });

  /** Undo. Any traveler can take back a check-in: it's the group's, like a Went mark. */
  app.delete("/checkins/:id", operation(), async (c) => {
    return (await commit(c, [tripData().prepare("DELETE FROM checkins WHERE id=?").bind(c.req.param("id"))], { status: 200, body: { ok: true } })).response;
  });

  /**
   * The only presence data family can read. Anything added here is public to them. For family, only stops their
   * served plan still has (worker/assets.ts `servedFamilyPlan`): an outcome for any other stop is left out and a
   * check-in at one keeps its time and note but loses its stop key, since keys name stops (`date~item-slug`).
   * Reaches back KEEPSAKE_DAYS (the Keepsake keeps the trip's check-ins) and at most PRESENCE_ROWS rows of each.
   */
  app.get("/presence", async (c) => {
    const [rows, outcomes] = await Promise.all([
      all<Raw>(tripData(), `SELECT ${COLS} FROM checkins WHERE at>? ORDER BY at DESC LIMIT ${PRESENCE_ROWS}`, since(KEEPSAKE_DAYS)),
      all<{ stop_key: string; outcome: "done" | "skipped"; set_at: string }>(tripData(), `SELECT stop_key,outcome,set_at FROM stop_outcomes ORDER BY set_at DESC LIMIT ${PRESENCE_ROWS}`),
    ]);
    let visible = (_key: string) => true;
    if (c.get("role") === "family") {
      const plan = await servedFamilyPlan(c.env, new URL(c.req.url).origin, { keepKeys: true });
      const keys = plan === null ? new Set<string>() : servedStopKeys(plan);
      visible = (key) => keys.has(key);
    }
    const checkins: FamilyCheckIn[] = rows.map((r) => ({ id: r.id, at: r.at, date: r.date, stop_key: r.stop_key && visible(r.stop_key) ? r.stop_key : null, note: r.note, travelers: parseNames(r.traveler_ids).map((id) => nameOf(id)) }));
    const presence: FamilyPresence = {
      checkins,
      outcomes: outcomes.filter((o) => visible(o.stop_key)).map((o): FamilyOutcome => ({ stop_key: o.stop_key, outcome: o.outcome, at: o.set_at })),
    };
    return c.json(presence, 200, { "cache-control": "private, no-store" });
  });
}
