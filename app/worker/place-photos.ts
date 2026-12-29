/**
 * A place's photo a traveler or owner uploads from its sheet (roadmap O.9, decided 2026-12-15): the bytes. The phone makes the three sizes
 * every plan photo has (src/lib/place-photo-upload.ts: a ~320 px square, ≤800 px and ≤1280 px, re-encoded, so a camera's location and
 * other metadata never leave it) and sends each here; the photo's record then goes into the draft through the plan's write path and the
 * write queue (`PUT /api/plan/images/:id` with `permission: uploaded`, checked in worker/plan/collections.ts).
 *
 *   PUT /api/place-photos/<12 hex>-t.webp | -m.webp | -f.webp     body: the image (WebP, or JPEG where the browser cannot make WebP)
 *
 * Who: owners and travelers. A follower never gets this far (worker/auth.ts answers 403 for a path they may not reach).
 *
 * The name is the first 12 hex of the SHA-256 of the full size, so the server checks it for `-f`; every size is create-only (as the shared
 * catalogue's are), so an upload never replaces a photo already stored under that name: the same bytes again is a retry and succeeds,
 * other bytes are refused. Served like every plan photo, at /api/img/<name> (worker/attachments.ts), with the type it was stored with.
 */
import type { App } from "./env";
import { BodyTooLarge, err, readAtMost } from "./http";
import { IMG_NAME, isWebp } from "./attachments";
import { hasFiles, tripFiles } from "./files";
import { log } from "./log";
import { withinRateLimit } from "./ratelimit";
import { fencedTripWrite } from "./trip-life";

/** A size of a photo, as the phone makes it: well under this. */
export const PLACE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
/** Sizes an account may send in an hour: three per photo. */
const UPLOADS_PER_HOUR = 60;

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** The image's own type, read from its first bytes (never from what the request says). */
export function photoType(body: Uint8Array): "image/webp" | "image/jpeg" | null {
  if (isWebp(body.buffer.slice(body.byteOffset, body.byteOffset + Math.min(12, body.byteLength)) as ArrayBuffer)) return "image/webp";
  return isJpeg(body) ? "image/jpeg" : null;
}

async function sha12(body: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  return [...digest.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function registerPlacePhotoRoutes(app: App) {
  app.put("/place-photos/:name", async (c) => {
    const name = c.req.param("name");
    if (!IMG_NAME.test(name)) return err(c, 400, "Name must be <12 hex>-t.webp, -m.webp or -f.webp");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    if (!(await withinRateLimit(c.env.DB, `place-photo:${c.get("userId")}`, UPLOADS_PER_HOUR, Date.now(), 3600_000))) {
      c.header("Retry-After", "3600");
      return err(c, 429, "Too many photos this hour");
    }
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > PLACE_PHOTO_MAX_BYTES) return err(c, 413, "Photo is over 2 MB");
    let body: Uint8Array;
    try {
      body = await readAtMost(c.req.raw.body, PLACE_PHOTO_MAX_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return err(c, 413, "Photo is over 2 MB");
      throw e;
    }
    const type = photoType(body);
    if (!type) return err(c, 415, "Send a WebP or JPEG image");
    const file = name.slice(0, 12);
    if (name.endsWith("-f.webp") && (await sha12(body)) !== file) return err(c, 400, "The name must be the first 12 hex of the full size's SHA-256");
    return fencedTripWrite(c, async () => {
      const store = tripFiles(c.env);
      const key = `img/${name}`;
      const created = await store.put(key, body, { httpMetadata: { contentType: type }, onlyIf: { etagDoesNotMatch: "*" } });
      if (!created) {
        const existing = await store.get(key);
        if (!existing) return err(c, 409, "Another upload of this photo is in progress: retry");
        if (!sameBytes(new Uint8Array(await existing.arrayBuffer()), body)) return err(c, 409, `${name} is already stored with other bytes and is never replaced`);
      } else log.info("place_photo.uploaded", { size: name.slice(13, 14) as "t" | "m" | "f" }, { outcome: "ok" });
      return c.json({ ok: true, name, size: body.byteLength });
    });
  });
}
