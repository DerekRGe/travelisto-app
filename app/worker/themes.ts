/**
 * The theme gallery (migration 0050): reusable looks, and the way a trip is given one.
 *
 * Every theme is checked against the schema (src/shared/theme.ts, which includes the contrast rule) on the way in:
 * an invalid or unreadable theme is never written, here or in a trip's row. A trip is given a COPY of a gallery
 * entry (`setTripTheme`), so editing the gallery never moves a live trip and a trip's own adjustments never change
 * the gallery. Phase 4's theme picker is a screen over these functions; nothing else writes themes.
 */
import { parseTheme, themeFieldErrors, ThemeSchema, type Theme } from "../src/shared/theme";
import { checkLookName, newLookKey } from "../src/shared/theme-edit";
import { hasGrant } from "./accounts";
import type { Env } from "./env";
import { clearTripCache } from "./trips";

export interface GalleryTheme {
  id: string;
  name: string;
  theme: Theme;
  /** The account that saved this look from the theme picker; null for a built-in look (which the app can never replace or remove). */
  createdBy: string | null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

interface Row {
  id: string;
  name: string;
  theme: string;
  created_by: string | null;
}

/** Every theme in the gallery, oldest first. A stored row that no longer parses is left out, not served. */
export async function listThemes(env: Pick<Env, "DB">): Promise<GalleryTheme[]> {
  const { results } = await env.DB.prepare("SELECT id, name, theme, created_by FROM themes ORDER BY created_at, id").all<Row>();
  const out: GalleryTheme[] = [];
  for (const r of results) {
    try {
      out.push({ id: r.id, name: r.name, theme: parseTheme(JSON.parse(r.theme)), createdBy: r.created_by });
    } catch {
      // never serve a row that fails the schema; it stays in the table to be fixed
    }
  }
  return out;
}

export async function getTheme(env: Pick<Env, "DB">, id: string): Promise<GalleryTheme | null> {
  const r = await env.DB.prepare("SELECT id, name, theme, created_by FROM themes WHERE id=?").bind(id).first<Row>();
  return r ? { id: r.id, name: r.name, theme: parseTheme(JSON.parse(r.theme)), createdBy: r.created_by } : null;
}

/** How many looks one account may keep in the shared gallery, and how many it may add an hour. */
export const GALLERY_PER_ACCOUNT = 30;
export const GALLERY_ADDS_PER_HOUR = 10;

/** Who may add to the shared gallery: an account that may make trips, and a platform admin. */
export async function canAddLooks(env: Pick<Env, "DB">, userId: string): Promise<boolean> {
  return (await hasGrant(env, userId, "trips.create")) || (await hasGrant(env, userId, "platform.admin"));
}

export type AddLookResult = { ok: true; entry: GalleryTheme } | { ok: false; code: "name" | "invalid" | "too_many"; fields?: Record<string, string> };

/**
 * Save a look to the shared gallery as a new entry (roadmap 4.2). Always a NEW key, so it can never replace a built-in look or
 * another person's entry; the stored theme is the schema's own parse of what came in, so it holds only the look's keys; the entry
 * records who added it. The name is plain text the person typed, shown to everyone who makes a trip: checked here, never logged.
 */
export async function addGalleryTheme(env: Pick<Env, "DB">, by: string, input: { name?: unknown; theme?: unknown }, now = new Date().toISOString()): Promise<AddLookResult> {
  const name = checkLookName(input.name);
  if (!name.ok) return { ok: false, code: "name", fields: { name: name.problem } };
  const checked = ThemeSchema.safeParse(input.theme);
  if (!checked.success) return { ok: false, code: "invalid", fields: themeFieldErrors(checked.error.issues) };
  const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM themes WHERE created_by=?").bind(by).first<{ n: number }>();
  if ((mine?.n ?? 0) >= GALLERY_PER_ACCOUNT) return { ok: false, code: "too_many" };
  const id = newLookKey();
  await env.DB.prepare("INSERT INTO themes (id, name, theme, created_at, updated_at, created_by) VALUES (?1, ?2, ?3, ?4, ?4, ?5)").bind(id, name.name, JSON.stringify(checked.data), now, by).run();
  return { ok: true, entry: { id, name: name.name, theme: checked.data, createdBy: by } };
}

/** Remove a look somebody saved (a platform admin's call). A built-in look is never removed; trips already given a copy keep theirs. */
export async function removeGalleryTheme(env: Pick<Env, "DB">, id: string): Promise<"removed" | "built_in" | "not_found"> {
  const r = await env.DB.prepare("DELETE FROM themes WHERE id=? AND created_by IS NOT NULL").bind(id).run();
  if ((r.meta.changes ?? 0) > 0) return "removed";
  return (await env.DB.prepare("SELECT 1 AS ok FROM themes WHERE id=?").bind(id).first()) ? "built_in" : "not_found";
}

/** Add a theme to the gallery or replace one. Throws (and writes nothing) if the theme or the names are invalid. */
export async function upsertTheme(env: Pick<Env, "DB">, entry: { id: string; name: string; theme: Theme | unknown }, now = new Date().toISOString()): Promise<void> {
  const theme = parseTheme(entry.theme);
  if (!ID.test(entry.id)) throw new Error("Invalid theme id: lower-case letters, digits and hyphens");
  const name = entry.name.trim();
  if (name.length < 1 || name.length > 60) throw new Error("A theme's name is 1 to 60 characters");
  await env.DB.prepare(
    `INSERT INTO themes (id, name, theme, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, theme=excluded.theme, updated_at=excluded.updated_at`,
  )
    .bind(entry.id, name, JSON.stringify(theme), now)
    .run();
}

/**
 * Give a trip a theme: a gallery entry's copy (`{ themeId }`), or a theme of its own (`{ theme }`, e.g. a gallery entry
 * the person adjusted; `themeId` then records which it started from). Validated before it is written. Returns false when
 * the trip or the gallery entry does not exist.
 */
export async function setTripTheme(env: Pick<Env, "DB">, tripId: string, choice: { themeId: string } | { theme: Theme | unknown; fromThemeId?: string }, now = new Date().toISOString()): Promise<boolean> {
  let theme: Theme;
  let fromId: string | null = null;
  if ("themeId" in choice) {
    const entry = await getTheme(env, choice.themeId);
    if (!entry) return false;
    theme = entry.theme;
    fromId = entry.id;
  } else {
    theme = parseTheme(choice.theme);
    fromId = choice.fromThemeId ?? null;
  }
  const r = await env.DB.prepare("UPDATE trips SET theme=?1, theme_id=?2, updated_at=?3 WHERE id=?4").bind(JSON.stringify(theme), fromId, now, tripId).run();
  clearTripCache();
  return (r.meta.changes ?? 0) > 0;
}
