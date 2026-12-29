/**
 * A trip's own icon (roadmap 5.13; decided 2026-12-04): an image made by an image model in the routine, or uploaded by the trip's
 * owner, that replaces the seal tile once the owner chooses it. The Worker holds no image key and makes no image: it stores, checks
 * and serves what it is given.
 *
 *   POST   /api/triage/icons             a run's candidate: three PNGs, the model and the prompt. Stored; never the trip's icon by itself.
 *   GET    /api/look/icons/:id/:size     a stored icon's image, for the owner's review card and the Look page (any member of the trip)
 *   PUT    /api/trip/icon {id}           an owner makes a stored icon the trip's icon (the review card's button)
 *   POST   /api/trip/icon/upload         an owner's own image, as three PNGs the browser made: stored and made the trip's icon at once
 *   DELETE /api/trip/icon                an owner goes back to the seal tile
 *
 * The images live in the trip's own files (worker/files.ts): icon/<id>/512.png, 192.png and 180.png, with icon/<id>/meta.json saying
 * where it came from (the model and the prompt for a generated one), who and when. Which one is the trip's icon is `trips.icon`
 * (migration 0090), read with the trip's row (worker/trips.ts), so serving an icon needs no database read; setting or clearing it
 * clears the trip cache. The Worker cannot resize, so whoever stores an icon sends all three sizes, and each is checked to be a real
 * PNG of exactly its square size, under its cap (src/shared/trip-icon.ts), before anything is written.
 *
 * Every icon URL a page links carries the icon's id in its `?v=` (worker/theme-delivery.ts), so a new icon is a new URL. An archived
 * trip takes none of the writes (worker/trip-life-guard.ts).
 */
import { z } from "zod";
import { checkIconPng, ICON_ID, ICON_MAX_BYTES, ICON_SIZES, IconId, type IconPngProblem, type IconSize, type IconSource, type TripIcon } from "../src/shared/trip-icon";
import type { App, Ctx, Env } from "./env";
import { type FileStore, type FilesEnv, filesOfTrip, hasFiles, tripFiles } from "./files";
import { err, parse } from "./http";
import { log } from "./log";
import { currentTrip, type TripContext } from "./trip-context";
import { fencedTripWrite } from "./trip-life";
import { clearTripCache } from "./trips";

/** Where an icon's image and its record are kept in the trip's files. */
export const iconKey = (id: string, size: IconSize) => `icon/${id}/${size}.png`;
const metaKey = (id: string) => `icon/${id}/meta.json`;

const newIconId = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A base64 image: a little room over its size's cap, so a slightly oversized one gets the cap's own words (`too_large`), not "invalid". */
const b64For = (size: IconSize) => z.string().min(1).max(Math.ceil((ICON_MAX_BYTES[size] * 1.25) / 3) * 4);
const imagesBody = z.object({ "512": b64For(512), "192": b64For(192), "180": b64For(180) }).strict();
const candidateBody = z.object({ images: imagesBody, model: z.string().trim().min(1).max(100), prompt: z.string().trim().min(1).max(4000) }).strict();
const uploadBody = z.object({ images: imagesBody }).strict();
const chooseBody = z.object({ id: IconId }).strict();

type Pngs = Record<IconSize, Uint8Array>;

function fromBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** The three images, decoded and checked; or why one of them may not be stored. */
function checkedImages(images: z.infer<typeof imagesBody>): { ok: true; pngs: Pngs } | { ok: false; reason: IconPngProblem; size: IconSize } {
  const pngs = {} as Pngs;
  for (const size of ICON_SIZES) {
    const bytes = fromBase64(images[size]);
    if (!bytes) return { ok: false, reason: "not_png", size };
    const problem = checkIconPng(bytes, size);
    if (problem) return { ok: false, reason: problem, size };
    pngs[size] = bytes;
  }
  return { ok: true, pngs };
}

const PROBLEM_TEXT: Record<IconPngProblem, (size: IconSize) => string> = {
  not_png: (s) => `The ${s} px image is not a PNG`,
  wrong_size: (s) => `The ${s} px image must be exactly ${s} by ${s} pixels`,
  too_large: (s) => `The ${s} px image is over ${Math.round(ICON_MAX_BYTES[s] / 1024)} KB`,
};

function refuse(c: Ctx, status: 400 | 404 | 413 | 415, reason: "not_png" | "wrong_size" | "too_large" | "invalid" | "not_found", message: string) {
  log.info("trip.icon_refused", { reason }, { outcome: "rejected" });
  return c.json({ error: message, code: reason }, status);
}

/** Store an icon's three images and its record under a new id. */
async function storeIcon(files: FileStore, pngs: Pngs, meta: { source: IconSource; model?: string; prompt?: string; by: string | null; run?: string | null }): Promise<string> {
  const id = newIconId();
  const at = new Date().toISOString();
  for (const size of ICON_SIZES) await files.put(iconKey(id, size), pngs[size], { httpMetadata: { contentType: "image/png" } });
  await files.put(metaKey(id), JSON.stringify({ id, ...meta, at }), { httpMetadata: { contentType: "application/json" } });
  log.info("trip.icon_stored", { source: meta.source });
  return id;
}

/** Whether the trip's files hold all three images of an icon. */
async function iconStored(files: FileStore, id: string): Promise<boolean> {
  const heads = await Promise.all(ICON_SIZES.map((s) => files.head(iconKey(id, s))));
  return heads.every(Boolean);
}

/** Make a stored icon the trip's icon, or clear it (null): the seal tile again. Returns false when the trip does not exist. */
export async function setTripIcon(env: Pick<Env, "DB">, tripId: string, icon: TripIcon | null, now = new Date().toISOString()): Promise<boolean> {
  const r = await env.DB.prepare("UPDATE trips SET icon=?1, updated_at=?2 WHERE id=?3").bind(icon ? JSON.stringify(icon) : null, now, tripId).run();
  clearTripCache();
  return (r.meta.changes ?? 0) > 0;
}

/** Where a stored icon came from, for the Look page and the card (the source only: the prompt stays in the files). */
export const tripIconState = (trip: TripContext) => (trip.icon ? { id: trip.icon.id, source: trip.icon.source } : null);

/**
 * The trip's own image for one icon size, or null to draw the seal tile: the trip has no icon, no bucket is bound, or the image is not
 * there (logged, never a 500).
 */
export async function storedIconPng(env: FilesEnv, trip: TripContext, size: IconSize): Promise<ReadableStream | null> {
  if (!trip.icon || !hasFiles(env)) return null;
  try {
    const obj = await filesOfTrip(env, trip.id).get(iconKey(trip.icon.id, size));
    if (obj) return obj.body;
    log.warn("trip.icon_missing", {});
  } catch (e) {
    log.warn("trip.icon_missing", {}, { err: e });
  }
  return null;
}

const noStore = { "cache-control": "no-store" } as const;
const OWNER_ONLY = "Only an owner can change the trip's icon";

export function registerIconRoutes(app: App) {
  // A run's candidate (roadmap 5.13): the routine made it with its image model and proposes it to the owner (`icon: <id>` in a change set
  // with `decider: owner`). Storing it changes nothing anyone sees.
  app.post("/triage/icons", async (c) => {
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    const [d, bad] = await parse(c, candidateBody);
    if (bad) {
      log.info("trip.icon_refused", { reason: "invalid" }, { outcome: "rejected" });
      return bad;
    }
    const checked = checkedImages(d.images);
    if (!checked.ok) return refuse(c, checked.reason === "too_large" ? 413 : checked.reason === "not_png" ? 415 : 400, checked.reason, PROBLEM_TEXT[checked.reason](checked.size));
    return fencedTripWrite(c, async () => {
      const id = await storeIcon(tripFiles(c.env), checked.pngs, { source: "generated", model: d.model, prompt: d.prompt, by: null, run: c.get("agentRun") ?? null });
      return c.json({ id }, 201, noStore);
    });
  });

  // A stored icon's image, for the owner's card and the Look page. Its id names one set of images that never changes.
  app.get("/look/icons/:id/:size", async (c) => {
    const id = c.req.param("id");
    const size = Number(c.req.param("size")) as IconSize;
    if (!ICON_ID.test(id) || !ICON_SIZES.includes(size) || !hasFiles(c.env)) return err(c, 404, "Not found");
    const obj = await tripFiles(c.env).get(iconKey(id, size));
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: { "content-type": "image/png", "content-length": String(obj.size), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
    });
  });

  // The owner's choice of a stored icon: the review card's "Use this icon" (then the card records the approval).
  app.put("/trip/icon", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNER_ONLY);
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    const [d, bad] = await parse(c, chooseBody);
    if (bad) {
      log.info("trip.icon_refused", { reason: "invalid" }, { outcome: "rejected" });
      return bad;
    }
    if (!(await iconStored(tripFiles(c.env), d.id))) return refuse(c, 404, "not_found", "That icon is no longer stored");
    const meta = await tripFiles(c.env).get(metaKey(d.id));
    const source: IconSource = meta ? (((await meta.json().catch(() => ({}))) as { source?: string }).source === "uploaded" ? "uploaded" : "generated") : "generated";
    if (!(await setTripIcon(c.env, trip.id, { id: d.id, source, at: new Date().toISOString(), by: c.get("userId") }))) return err(c, 404, "Not found");
    log.info("trip.icon_set", { source });
    return c.json({ icon: { id: d.id, source } }, 200, noStore);
  });

  // The owner's own image: the browser cut it square and made the three sizes (pages/LookPage.tsx). It is the trip's icon at once.
  app.post("/trip/icon/upload", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNER_ONLY);
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    const [d, bad] = await parse(c, uploadBody);
    if (bad) {
      log.info("trip.icon_refused", { reason: "invalid" }, { outcome: "rejected" });
      return bad;
    }
    const checked = checkedImages(d.images);
    if (!checked.ok) return refuse(c, checked.reason === "too_large" ? 413 : checked.reason === "not_png" ? 415 : 400, checked.reason, PROBLEM_TEXT[checked.reason](checked.size));
    return fencedTripWrite(c, async () => {
      const by = c.get("userId");
      const id = await storeIcon(tripFiles(c.env), checked.pngs, { source: "uploaded", by });
      if (!(await setTripIcon(c.env, trip.id, { id, source: "uploaded", at: new Date().toISOString(), by }))) return err(c, 404, "Not found");
      log.info("trip.icon_set", { source: "uploaded" });
      return c.json({ icon: { id, source: "uploaded" } }, 201, noStore);
    });
  });

  // Back to the seal tile. The stored images stay (an older proposal can still offer them).
  app.delete("/trip/icon", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNER_ONLY);
    const trip = currentTrip();
    if (!trip) return err(c, 404, "Not found");
    if (!(await setTripIcon(c.env, trip.id, null))) return err(c, 404, "Not found");
    log.info("trip.icon_cleared", {});
    return c.json({ icon: null }, 200, noStore);
  });
}
