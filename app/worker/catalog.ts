/** The target catalogue: which ids people may react to, comment on or book, from the trip's plan (its published version, or the deployed content). */
import { currentTripId, tripData } from "./trip-context";
import { isHandAdded } from "./plan/explore-added";
import { planFile, publishedVersion } from "./plan/published";
import type { Row } from "./db";
import type { Ctx, Env } from "./env";
import { err } from "./http";
import { log } from "./log";

interface TargetCatalog {
  items: Set<string>;
  discussions: Set<string>;
  tasks: Set<string>;
  changesets: Set<string>;
  /** Option ids of each group decision (a change set with `options`). */
  options: Map<string, Set<string>>;
  /** Change sets only a trip owner decides (`decider: owner`, roadmap 5.8). */
  ownerDecides: Set<string>;
  /** Transport legs: who each is for and when, for working out who a booking covers. */
  legs: Map<string, { travelers?: string; date?: string; depart_time?: string }>;
  /** The day each bookable item happens: a hotel's check-in, else its date (when money on it falls due by default). */
  dates: Map<string, string>;
  /** The photo each item shows (its file; never a logo), from the plan's `images`: what a photo request is about (worker/photo-requests.ts). */
  photos: Map<string, string>;
}

/**
 * Catalogues built in this isolate, by what they were built from: `deploy` (the deployment's own plan files, the same for every trip
 * that has not published) or `<trip id>:<published version>`. One isolate serves many trips, and a publish changes a trip's plan with no
 * deploy, so a catalogue is never "the" catalogue: the key names the plan it describes. Bounded: the oldest is dropped past MAX_CATALOGS.
 */
const catalogs = new Map<string, Promise<TargetCatalog>>();
const MAX_CATALOGS = 8;
const records = (value: unknown): Row[] =>
  Array.isArray(value) ? value.filter((entry): entry is Row => typeof entry === "object" && entry !== null) : [];
const addString = (set: Set<string>, value: unknown) => {
  if (typeof value === "string" && value) set.add(value);
};

/** The target catalogue of this trip's plan: its published version, or the deployed content when it has none. */
export async function loadTargetCatalog(env: Env, origin: string): Promise<TargetCatalog> {
  const version = await publishedVersion();
  const key = version === null ? "deploy" : `${currentTripId()}:${version}`;
  let promise = catalogs.get(key);
  if (!promise) {
    promise = (async () => {
      const get = (name: "content" | "pages" | "private") => planFile(env, origin, name);
      const [contentResponse, pagesResponse, privateResponse] = await Promise.all([get("content"), get("pages"), get("private")]);
      if (!contentResponse.ok || !pagesResponse.ok) throw new Error("the plan's content catalogue is unavailable");
      // A published plan's private file is always there: a failed read must not be remembered as "no budget rows" for this version.
      if (version !== null && !privateResponse.ok) throw new Error("the plan's private part is unavailable");
      const content = (await contentResponse.json()) as Row;
      // The travelers' part adds the budget rows and the bookings/ and budget/ pages (all comment targets).
      const priv = privateResponse.ok ? ((await privateResponse.json()) as Row) : {};
      if (priv.budget) content.budget = priv.budget;
      const pages = [...records(await pagesResponse.json()), ...records(priv.pages)];
      const items = new Set<string>();
      const discussions = new Set<string>();
      const tasks = new Set<string>();
      const changesets = new Set<string>();
      const options = new Map<string, Set<string>>();
      const ownerDecides = new Set<string>();
      const legs = new Map(records(content.transport).filter((l) => typeof l.id === "string").map((l) => [l.id as string, l as { travelers?: string; date?: string; depart_time?: string }]));

      const dates = new Map<string, string>();
      for (const group of ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"] as const) {
        for (const row of records(content[group])) {
          addString(items, row.id);
          const day = typeof row.check_in === "string" && row.check_in ? row.check_in : typeof row.date === "string" ? row.date : "";
          if (typeof row.id === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) dates.set(row.id, day);
        }
      }
      const photos = new Map<string, string>();
      if (typeof content.images === "object" && content.images !== null)
        for (const [id, info] of Object.entries(content.images as Record<string, unknown>)) {
          const img = typeof info === "object" && info !== null ? (info as Row) : {};
          if (typeof img.file === "string" && img.file && img.kind !== "logo") photos.set(id, img.file);
        }
      const budget = typeof content.budget === "object" && content.budget !== null ? (content.budget as Row) : undefined;
      for (const row of records(budget?.rows)) addString(items, row.item_id);
      for (const day of records(content.days)) {
        addString(discussions, day.date);
        for (const stop of records(day.stops)) addString(items, stop.ref);
      }
      for (const changeset of records(content.changesets)) {
        addString(changesets, changeset.id);
        addString(discussions, changeset.id);
        if (changeset.decider === "owner") addString(ownerDecides, changeset.id);
        const opts = records(changeset.options);
        if (typeof changeset.id === "string" && opts.length) {
          const ids = new Set<string>();
          for (const o of opts) addString(ids, o.id);
          options.set(changeset.id, ids);
        }
      }
      for (const page of records(pages)) {
        addString(discussions, page.slug);
        for (const heading of records(page.headings)) {
          if (typeof page.slug === "string" && typeof heading.id === "string") discussions.add(`${page.slug}#${heading.id}`);
        }
        for (const task of records(page.tasks)) addString(tasks, task.id);
      }
      // Prepare tasks (data/prep-tasks.csv) are ticked by id.
      for (const task of records(content.prepTasks)) addString(tasks, task.id);
      for (const id of items) discussions.add(id);
      for (const id of tasks) discussions.add(id);
      return { items, discussions, tasks, changesets, options, ownerDecides, legs, dates, photos };
    })().catch((e) => {
      catalogs.delete(key);
      throw e;
    });
    catalogs.set(key, promise);
    for (const old of [...catalogs.keys()].slice(0, Math.max(0, catalogs.size - MAX_CATALOGS))) catalogs.delete(old);
  }
  return promise;
}

type TargetScope = Exclude<keyof TargetCatalog, "options" | "dates" | "ownerDecides" | "photos">;

/** The photo each item shows in this trip's plan (its published version, else the deployed content): item id -> file. Throws when the plan can't be read. */
export async function shownPhotos(c: Ctx): Promise<ReadonlyMap<string, string>> {
  return (await loadTargetCatalog(c.env, c.req.url)).photos;
}

/** The day an item happens (a hotel's check-in, else its date), from the deployed content; undefined when it has none. */
export async function itemDateOf(c: Ctx, id: string): Promise<string | undefined> {
  try {
    return (await loadTargetCatalog(c.env, c.req.url)).dates.get(id);
  } catch {
    return undefined;
  }
}
export async function requireKnownTarget(c: Ctx, id: string, scope: TargetScope): Promise<Response | undefined> {
  try {
    const catalog = await loadTargetCatalog(c.env, c.req.url);
    if (catalog[scope].has(id)) return undefined;
    // Prep tasks added in the app (worker/prep.ts) live in D1, and are ticked and overridden by id too.
    if (scope === "tasks" && /^pc-[a-z0-9]{6,24}$/.test(id)) {
      const exists = await tripData().prepare("SELECT 1 AS found FROM prep_custom WHERE id=? AND status='active'").bind(id).first<{ found: number }>();
      if (exists) return undefined;
    }
    // Backlog IDs are created dynamically in D1 and may be used as discussion targets.
    if (scope === "discussions" && /^bl-[a-z0-9]{6,24}$/.test(id)) {
      const exists = await tripData().prepare("SELECT 1 AS found FROM backlog WHERE id=?").bind(id).first<{ found: number }>();
      if (exists) return undefined;
    }
    // An Explore option added by hand is shown before a publish lists it (worker/plan/explore-added.ts): people react to it and discuss it at once.
    if ((scope === "items" || scope === "discussions") && /^[a-z0-9][a-z0-9-]*$/.test(id) && (await isHandAdded(tripData(), id))) return undefined;
    return err(c, 400, "Unknown target id");
  } catch (e) {
    log.error("db.read_failed", e, { part: "catalog" });
    return err(c, 503, "Content catalogue is temporarily unavailable");
  }
}
