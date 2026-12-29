/**
 * What is new in Explore for one person (decided 2026-12-10): the options the routine found on the trip's sites to search
 * (`discovery_items`, worker/discovery.ts) and which of them this person has seen. The app works out what is new for them from the two
 * and the plan it holds (src/shared/explore-new.ts), for the card on Home and the "New" mark.
 *
 *   GET /api/trip/explore/new    -> ExploreNew  (owners and travelers; a follower never reaches /api/trip, worker/auth.ts)
 *   PUT /api/trip/explore/seen   { ids } -> ExploreNew: this person has seen these options (their cards were on screen)
 *
 * Seen is kept for each option, never for a whole list: the app says so when an option's card was on screen, so one behind a filter or
 * in a closed group stays new. The marks are the person's, not the device's, as a document's are: kept in the trip's `user_seen`
 * under `explore:item:<id>` (one row per person and option). A mark is never taken back, and saying it again changes nothing. The
 * time of a mark is the Worker's own clock: the app sends ids only, so no time written by a device is ever compared with a stored one.
 */
import { z } from "zod";
import { DISCOVER_NEW_DAYS } from "../src/shared/discovery";
import { EXPLORE_SEEN_MAX, type ExploreNew } from "../src/shared/explore-new";
import type { DiscoverItemKind } from "../src/shared/trip-sources";
import { all, now } from "./db";
import type { App } from "./env";
import { parse } from "./http";
import { tripData } from "./trip-context";

const noStore = { "cache-control": "no-store" } as const;
const SEEN = "explore:item:";
/** Options found since then are the ones that can be new (and whose marks are worth keeping). */
const since = (t: number) => new Date(t - DISCOVER_NEW_DAYS * 24 * 3_600_000).toISOString();

/** The options found in the last DISCOVER_NEW_DAYS, and which of them this person has seen. Ids of rows not published yet are in it: the app shows only what its plan holds. */
async function exploreNew(db: D1Database, userId: string, t = Date.now()): Promise<ExploreNew> {
  const [found, seen] = await Promise.all([
    all<{ item_id: string; kind: DiscoverItemKind; found_at: string }>(db, "SELECT item_id, kind, found_at FROM discovery_items WHERE found_at >= ? ORDER BY found_at DESC, item_id", since(t)),
    all<{ what: string }>(db, "SELECT what FROM user_seen WHERE user_id=? AND what LIKE 'explore:item:%'", userId),
  ]);
  const marked = new Set(seen.map((r) => r.what.slice(SEEN.length)));
  return { found: found.map((r) => ({ id: r.item_id, kind: r.kind, at: r.found_at })), seen: found.filter((r) => marked.has(r.item_id)).map((r) => r.item_id) };
}

const SeenBody = z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(EXPLORE_SEEN_MAX) }).strict();

/** The app's routes: what is new in Explore for this person (travelers; a follower never reaches /api/trip, worker/auth.ts). */
export function registerExploreNewRoutes(app: App) {
  app.get("/trip/explore/new", async (c) => c.json(await exploreNew(tripData(), c.get("userId") as string), 200, noStore));

  // Only an option the routine found lately is marked: any other id is ignored. Marks of options that are no longer news are dropped
  // in the same batch, so a person's rows stay as few as the options that can be new.
  app.put("/trip/explore/seen", async (c) => {
    const [body, bad] = await parse(c, SeenBody);
    if (bad) return bad;
    const db = tripData();
    const userId = c.get("userId") as string;
    const t = Date.now();
    const ids = [...new Set(body.ids)];
    const at = now();
    await db.batch([
      ...ids.map((id) =>
        db
          .prepare("INSERT INTO user_seen (user_id,what,seen_at) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM discovery_items WHERE item_id=? AND found_at >= ?) ON CONFLICT(user_id,what) DO NOTHING")
          .bind(userId, `${SEEN}${id}`, at, id, since(t)),
      ),
      db
        .prepare(`DELETE FROM user_seen WHERE user_id=? AND what LIKE 'explore:item:%' AND substr(what, ${SEEN.length + 1}) NOT IN (SELECT item_id FROM discovery_items WHERE found_at >= ?)`)
        .bind(userId, since(t)),
    ]);
    return c.json(await exploreNew(db, userId, t), 200, noStore);
  });
}
