/**
 * What the routine would do with a map, done by the timer without it (roadmap O.10e and O.10f; docs/development/architecture.md section 9, rows 22
 * and 15). Two steps of the 5-minute tick, each for one trip:
 *
 *   fillOptionCoordinates  a hand-added option (a Quick Add) with no coordinates gets them: first from its map link (`source_url`, the
 *                          link the person pasted, read by src/shared/map-link.ts, a short link followed by worker/map-link.ts), else
 *                          from one clear map-search match for its name and city (worker/geocoder.ts), else it is left as it is.
 *   placeEventAddresses    an event's typed address (`stop_edits.address`) with one clear match becomes a private place the stop refers
 *                          to, as `plan add` and the triage skill do it (.claude/skills/trip-triage/references/days.md): a `places` row
 *                          (`private: yes`), then the event's `item_id`. No match, or several, leaves the event waiting for the agent.
 *
 * Rules both keep:
 *   - A value a person typed is never overwritten: an option with a latitude or a longitude is not touched, and the write is fenced by the
 *     row's revision, so a person's edit between the read and the write wins (the write is refused and the option is read again later).
 *   - Written through `putRow`, the one function the Trip API's plan routes store a row with, so the schema and the change log apply.
 *     Attributed to the assistant (`APP_ACTOR`): the plan has no actor of its own for the app.
 *   - Its plan writes carry the run id `GEO_RUN`, so a routine's guarded publish carries them (worker/plan/publish.ts) instead of refusing the draft.
 *   - An event's typed address goes to the map search only where the deployment opts in (`GEOCODE_EVENT_ADDRESSES=on`): it can be someone's home.
 *   - Skipped for a trip whose agent lock is held (a run is working on the plan), bounded to `MAX_PER_TRIP` rows a tick, and inside the
 *     shared database's per-tick budget (the trip's own database is not part of it).
 *   - A row looked at and not placed is remembered (`geo_tried:<id>` in the trip's `meta`, with the row's revision), so it is not looked
 *     at again until a person changes it. A lookup that could not be made (rate gap, budget, the service down) is not remembered.
 *
 * A place the timer makes is a draft row. The event is linked to it only once a publish holds it (the readers get their pin from the
 * published plan), and until then the event is kept off the agent's list (`PLACE_MADE`, worker/stop-edits.ts), so the agent never makes a second place.
 */
import { ASSISTANT } from "../src/shared/plan/people";
import { readMapLink } from "../src/shared/map-link";
import { all } from "./db";
import { rosterNow } from "./accounts";
import type { Env } from "./env";
import { geocode, geocoderEndpoint } from "./geocoder";
import { locate } from "./map-link";
import { items } from "./plan/collections";
import { putRow } from "./plan/write";
import { GEO_RUN } from "./plan/publish";
import { PLACE_MADE, pendingStopPlaces, placeStopEdits } from "./stop-edits";
import { tripData } from "./trip-context";
import { currentLock } from "./triage";

/** Who the plan's change log names for what the timer writes. */
export const APP_ACTOR = ASSISTANT;
export const MAX_PER_TRIP = 3;
const TRIED = "geo_tried:";

type Data = Record<string, string>;
interface Candidate {
  id: string;
  kind: string;
  revision: number;
  data: Data;
}

const isMember = () => {
  const people = rosterNow().people;
  return (id: string) => people.has(id);
};

const parse = (json: string): Data | null => {
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Data) : null;
  } catch {
    return null;
  }
};

const setMeta = (db: D1Database, key: string, value: string) =>
  db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, new Date().toISOString());

const triedMarks = async (db: D1Database): Promise<Map<string, string>> =>
  new Map((await all<{ key: string; value: string }>(db, "SELECT key, value FROM meta WHERE key LIKE ?", `${TRIED}%`)).map((r) => [r.key.slice(TRIED.length), r.value]));

/** City slug to the name the plan gives it, from the destination rows. */
async function cityNames(db: D1Database): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const r of await all<{ id: string; data: string }>(db, "SELECT id, data FROM plan_items WHERE kind='destination'")) {
    const name = parse(r.data)?.name_en;
    if (name) names.set(r.id.replace(/^dest-/, ""), name);
  }
  return names;
}
const cityName = (names: Map<string, string>, slug: string) => names.get(slug) ?? slug.replace(/-/g, " ");

export interface StepResult {
  n: number;
  result?: string;
}

/** The hand-added options still without coordinates (the Quick Add line of a row as it stands now, worker/plan/explore-added.ts). */
async function optionCandidates(db: D1Database): Promise<Candidate[]> {
  const rows = await all<{ id: string; kind: string; revision: number; data: string }>(
    db,
    `SELECT DISTINCT i.id, i.kind, i.revision, i.data FROM plan_changes c JOIN plan_items i ON i.id = c.row_id
      WHERE c.quick_add = 1 AND c.tbl = 'plan_items' AND c.action = 'add' AND COALESCE(c.version, -1) <> 0
        AND NOT EXISTS (SELECT 1 FROM meta t WHERE t.key = '${TRIED}' || i.id AND t.value = CAST(i.revision AS TEXT))
        AND NOT EXISTS (SELECT 1 FROM plan_changes n WHERE n.tbl = 'plan_items' AND n.row_id = c.row_id AND n.id > c.id AND n.action IN ('add', 'remove'))
        AND i.status <> 'rejected' AND json_extract(i.data, '$.lat') IS NULL AND json_extract(i.data, '$.lng') IS NULL
      ORDER BY c.id LIMIT 50`,
  );
  return rows.flatMap((r) => {
    const data = parse(r.data);
    return data ? [{ id: r.id, kind: r.kind, revision: Number(r.revision), data }] : [];
  });
}

/** O.10e. */
export async function fillOptionCoordinates(env: Env): Promise<StepResult> {
  const db = tripData();
  const found = await optionCandidates(db);
  if (!found.length) return { n: 0 };
  if (await currentLock()) return { n: 0, result: "locked" };
  const tried = await triedMarks(db);
  const todo = found.filter((c) => tried.get(c.id) !== String(c.revision)).slice(0, MAX_PER_TRIP);
  if (!todo.length) return { n: 0 };

  let names: Map<string, string> | null = null;
  let n = 0;
  const marks: D1PreparedStatement[] = [];
  for (const c of todo) {
    let point: { lat: number; lng: number } | null = null;
    const link = c.data.source_url?.trim();
    if (link) {
      const hit = readMapLink(link);
      if (hit) point = hit;
      else {
        const answer = await locate(link).catch(() => ({ ok: false as const }));
        if (answer.ok && answer.lat !== undefined && answer.lng !== undefined) point = { lat: answer.lat, lng: answer.lng };
      }
    }
    if (!point && c.data.name_en?.trim() && geocoderEndpoint(env)) {
      names ??= await cityNames(db);
      const city = c.data.city ? cityName(names, c.data.city) : "";
      const answer = await geocode(env, [c.data.name_en.trim(), city].filter(Boolean).join(", "));
      if (answer.kind === "unavailable") break; // not asked, or not answered: nothing is remembered, a later tick tries again
      if (answer.kind === "one") point = answer;
    }
    if (!point) {
      marks.push(setMeta(db, TRIED + c.id, String(c.revision)));
      continue;
    }
    const written = await putRow(db, items, [c.id], { kind: c.kind, data: { ...c.data, lat: String(point.lat), lng: String(point.lng) } }, undefined, APP_ACTOR, new Date().toISOString(), isMember(), c.revision, undefined, { run: GEO_RUN });
    if (written.status === 200 || written.status === 201) n++;
    else if (written.status === 400) marks.push(setMeta(db, TRIED + c.id, String(c.revision))); // the row does not pass its schema as it is: leave it to a person
  }
  if (marks.length) await db.batch(marks);
  return { n };
}

/** The day's city slug, from its front matter; null for a day with none, or a transit day. */
async function dayCity(db: D1Database, date: string): Promise<string | null> {
  const row = await db.prepare("SELECT data FROM plan_days WHERE date=?").bind(date).first<{ data: string }>();
  const city = row ? (parse(row.data) as { city?: unknown } | null)?.city : null;
  return typeof city === "string" && city && city !== "transit" ? city : null;
}

/** The first id `pl-event-<date>-<n>` no plan row has. */
async function freePlaceId(db: D1Database, date: string): Promise<string> {
  const taken = new Set((await all<{ id: string }>(db, "SELECT id FROM plan_items WHERE id LIKE ?", `pl-event-${date}-%`)).map((r) => r.id));
  for (let n = 1; ; n++) if (!taken.has(`pl-event-${date}-${n}`)) return `pl-event-${date}-${n}`;
}

/** Events the timer made a place for, now linked if a publish holds the place, or free again for the agent if the place is gone. */
async function linkPublished(db: D1Database): Promise<number> {
  const made = await all<{ key: string; value: string }>(db, "SELECT key, value FROM meta WHERE key LIKE ?", `${PLACE_MADE}%`);
  let linked = 0;
  for (const m of made) {
    const edit = m.key.slice(PLACE_MADE.length);
    const exists = await db.prepare("SELECT 1 AS found FROM plan_items WHERE id=?").bind(m.value).first();
    const published = exists ? await db.prepare("SELECT 1 AS found FROM plan_changes WHERE tbl='plan_items' AND row_id=? AND version > 0 LIMIT 1").bind(m.value).first() : null;
    if (exists && !published) continue;
    if (published) linked += (await placeStopEdits(db, [{ id: edit, item_id: m.value }])).length ? 0 : 1;
    await db.prepare("DELETE FROM meta WHERE key=?").bind(m.key).run();
  }
  return linked;
}

/** O.10f. */
export async function placeEventAddresses(env: Env): Promise<StepResult> {
  const db = tripData();
  // One read when there is nothing to do (a quiet tick's budget, worker/d1-load.test.ts): an event with an address and no place yet, made or not.
  const open = await db.prepare("SELECT 1 AS found FROM stop_edits WHERE reverted_at IS NULL AND applied_at IS NULL AND action IN ('add','rename') AND address IS NOT NULL AND address <> '' AND item_id IS NULL LIMIT 1").first();
  if (!open) return { n: 0 };
  if (await currentLock()) return { n: 0, result: "locked" };
  let n = await linkPublished(db);
  const pending = await pendingStopPlaces(db);
  if (!pending.length || !geocoderEndpoint(env) || env.GEOCODE_EVENT_ADDRESSES?.trim().toLowerCase() !== "on") return { n };
  const tried = await triedMarks(db);
  const todo = pending.filter((e) => !tried.has(e.id)).slice(0, MAX_PER_TRIP);
  if (!todo.length) return { n };

  const names = await cityNames(db);
  const marks: D1PreparedStatement[] = [];
  for (const e of todo) {
    const address = e.address?.trim();
    const city = address ? await dayCity(db, e.date) : null;
    if (!address || !city) {
      marks.push(setMeta(db, TRIED + e.id, "1")); // no address to look for, or no city to put the place in: the agent decides
      continue;
    }
    const name = cityName(names, city);
    const answer = await geocode(env, address.toLowerCase().includes(name.toLowerCase()) ? address : `${address}, ${name}`);
    if (answer.kind === "unavailable") break;
    if (answer.kind !== "one") {
      marks.push(setMeta(db, TRIED + e.id, "1"));
      continue;
    }
    const id = await freePlaceId(db, e.date);
    const data: Data = {
      id,
      city,
      kind: "other",
      name_en: e.title?.trim() || "Event",
      address_local: address,
      lat: String(answer.lat),
      lng: String(answer.lng),
      notes: "A traveler gave this address for an event; the app found it on the map.",
      private: "yes",
    };
    const written = await putRow(db, items, [id], { kind: "place", data }, undefined, APP_ACTOR, new Date().toISOString(), isMember(), undefined, undefined, { run: GEO_RUN });
    if (written.status === 201) {
      marks.push(setMeta(db, PLACE_MADE + e.id, id));
      n++;
    } else marks.push(setMeta(db, TRIED + e.id, "1"));
  }
  if (marks.length) await db.batch(marks);
  return { n };
}
