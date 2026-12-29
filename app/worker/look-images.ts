/** Shared design assets, reusable by every gallery look. These images must contain no trip or personal content. */
import { LOOK_IMAGE_ID, LOOK_IMAGE_MAX_BYTES, checkLookImage } from "../src/shared/look-image";
import type { App } from "./env";
import { hasFiles, sharedFiles } from "./files";
import { BodyTooLarge, readBody } from "./http";
import { originAllowed } from "./auth-instance";
import { identityOf } from "./auth";
import { canAddLooks } from "./themes";
import { withinRateLimit } from "./ratelimit";
import { log } from "./log";

export const lookImageKey = (id: string) => `look-images/${id}.png`;
const noStore = { "cache-control": "no-store" };

export function registerLookImageRoutes(app: App) {
  // Like the gallery itself, all signed-in accounts can read these shared, non-personal design assets.
  app.get("/portal/look-images/:file", async (c) => {
    if (!(await identityOf(c.env, c.req.raw))) return c.json({ error: "Unauthorized" }, 401, noStore);
    const file = c.req.param("file");
    const id = file.endsWith(".png") ? file.slice(0, -4) : "";
    if (!LOOK_IMAGE_ID.test(id)) return c.json({ error: "Not found" }, 404, noStore);
    if (!hasFiles(c.env)) return c.json({ error: "File storage is unavailable" }, 503, noStore);
    const obj = await sharedFiles(c.env).get(lookImageKey(id));
    if (!obj) return c.json({ error: "Not found" }, 404, noStore);
    return new Response(obj.body, { headers: { "content-type": "image/png", "content-length": String(obj.size), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
  });

  app.post("/portal/look-images", async (c) => {
    if (!originAllowed(c.env, new URL(c.req.url), c.req.header("origin") ?? null)) return c.json({ error: "Invalid origin" }, 403, noStore);
    if (c.req.header("content-type")?.split(";")[0] !== "image/png") return c.json({ error: "Use a PNG image" }, 415, noStore);
    const who = await identityOf(c.env, c.req.raw);
    if (!who) return c.json({ error: "Unauthorized" }, 401, noStore);
    if (!(await canAddLooks(c.env, who.user.id))) return c.json({ error: "Forbidden" }, 403, noStore);
    if (!(await withinRateLimit(c.env.DB, `look-image:${who.user.id}`, 10, Date.now(), 3600_000))) return c.json({ error: "Too many artwork uploads this hour" }, 429, { ...noStore, "retry-after": "3600" });
    if (!hasFiles(c.env)) return c.json({ error: "File storage is unavailable" }, 503, noStore);
    let bytes: Uint8Array;
    try { bytes = await readBody(c.req.raw, LOOK_IMAGE_MAX_BYTES); }
    catch (e) { if (e instanceof BodyTooLarge) return c.json({ error: "The artwork is over 2 MB" }, 413, noStore); throw e; }
    const bad = checkLookImage(bytes);
    if (bad) return c.json({ error: "Use a transparent PNG, no larger than 2048 pixels or 2 MB", code: bad }, bad === "too_large" ? 413 : 400, noStore);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const id = [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
    await sharedFiles(c.env).put(lookImageKey(id), bytes, { httpMetadata: { contentType: "image/png" } });
    log.info("gallery.art_uploaded", {});
    return c.json({ id }, 201, noStore);
  });
}
