/**
 * POST /api/link-preview: what a pasted link is called, read server-side so the phone never contacts the site.
 *
 * Safety (the address is chosen by the caller): https on the default port only; a public-looking host name only
 * (no IP literal, no single-label or internal names, never this app's own host); redirects followed by hand, a few
 * hops, every hop checked again; 3 seconds in all; HTML only; at most MAX_BYTES read. The answer is cached in D1, for this trip alone: a
 * page's title can be private to whoever holds its address, so what one trip looked up never answers another.
 *
 * The page's picture (og:image) is fetched the same careful way and kept in R2, so the app shows it from its own
 * address: `image` in the answer is `/api/link-preview/img/<hash>`, never the site's own address. A picture that
 * can't be fetched, isn't a plain photo format, or is over MAX_IMAGE_BYTES is simply left out.
 */
import { z } from "zod";
import { withinRateLimit } from "./ratelimit";
import type { App, Env } from "./env";
import { err, parse } from "./http";
import { currentTripId, tripData } from "./trip-context";
import { log } from "./log";
import { type FileStore, hasFiles, sharedFiles, tripFiles } from "./files";

export interface LinkPreview {
  ok: boolean;
  title?: string;
  description?: string;
  image?: string;
  site?: string;
}

const MAX_HOPS = 3;
const TIMEOUT_MS = 3000;
const MAX_BYTES = 256 * 1024;
const MAX_DECLARED = 2 * 1024 * 1024;
const OK_TTL = 24 * 60 * 60_000;
const MISS_TTL = 10 * 60_000;
/** A cached answer nobody asked for again is dropped after this long, when the next one is kept. */
const KEPT_MS = 7 * OK_TTL;
const PER_MINUTE = 30;
const MAX_IMAGE_BYTES = 1_500_000;
const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif|avif)\b/i; // never SVG: it can carry script
const IMG_HASH = /^[0-9a-f]{40}$/;
/** The app's own address for a stored preview picture. */
export const previewImagePath = (hash: string) => `/api/link-preview/img/${hash}`;
export const isPreviewImagePath = (s: string) => /^\/api\/link-preview\/img\/[0-9a-f]{40}$/.test(s);
const INTERNAL_SUFFIX = /\.(local|localhost|internal|lan|home|corp|intranet|private|arpa|test|invalid|example)$/;

const imageKey = (hash: string) => `link-preview/${hash}`;
/** Did this trip look the picture up itself? Asked before an idea keeps its address, so an idea never names another trip's picture. */
export async function isOwnPreviewImage(env: Env, path: string): Promise<boolean> {
  return hasFiles(env) && !!(await tripFiles(env).head(imageKey(path.slice(path.lastIndexOf("/") + 1))));
}

/** True for a host that looks like a public name: letters in the last label, at least one dot, not internal, not `own`. */
export function isPublicHost(host: string, own?: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (!h || h.startsWith("[") || h.includes(":")) return false; // IPv6 literal
  if (own && h === own.toLowerCase()) return false;
  if (h === "localhost" || INTERNAL_SUFFIX.test(h)) return false;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h)) return false;
  // The top level has letters: "127.0.0.1", "2130706433" and "0x7f.1" are numbers, never a registered name.
  return /^([a-z]{2,}|xn--[a-z0-9-]+)$/.test(h.slice(h.lastIndexOf(".") + 1));
}

/** The URL if it may be fetched, else null. */
export function safeUrl(raw: string, own?: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  return isPublicHost(u.hostname, own) ? u : null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff) || 32))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff) || 32))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();

/** Open Graph / Twitter / <title> tags out of the start of an HTML page. */
export function parsePreview(html: string, finalUrl: URL): LinkPreview {
  const meta = new Map<string, string>();
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
    const k = attr("property") ?? attr("name");
    const v = attr("content");
    const key = (k?.[1] ?? k?.[2] ?? k?.[3])?.toLowerCase();
    const val = v?.[1] ?? v?.[2] ?? v?.[3];
    if (key && val !== undefined && !meta.has(key)) meta.set(key, decode(val));
  }
  const pageTitle = html.match(/<title[^>]*>([\s\S]{0,500}?)<\/title>/i)?.[1];
  const title = meta.get("og:title") || meta.get("twitter:title") || (pageTitle ? decode(pageTitle) : "");
  const description = meta.get("og:description") || meta.get("twitter:description") || meta.get("description") || "";
  let image: string | undefined;
  const rawImage = meta.get("og:image") || meta.get("og:image:url") || meta.get("twitter:image") || meta.get("twitter:image:src");
  if (rawImage) {
    try {
      const i = new URL(rawImage, finalUrl);
      if (i.protocol === "https:") image = i.toString().slice(0, 1000);
    } catch {
      /* ignore */
    }
  }
  const site = meta.get("og:site_name") || finalUrl.hostname.replace(/^www\./, "");
  return {
    ok: !!(title || description),
    title: title ? title.slice(0, 200) : undefined,
    description: description ? description.slice(0, 300) : undefined,
    image,
    site: site.slice(0, 80),
  };
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = "";
  let n = 0;
  while (n < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    n += value.byteLength;
    out += dec.decode(value, { stream: true });
  }
  await reader.cancel().catch(() => {});
  return out.slice(0, MAX_BYTES);
}

/** Fetch and read one page. Anything wrong (unsafe hop, timeout, not HTML, too big) is `{ ok: false }`. */
export async function fetchPreview(raw: string, own?: string): Promise<LinkPreview> {
  const first = safeUrl(raw, own);
  if (!first) return { ok: false };
  let url: URL = first;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      // The host of a link someone pasted is theirs: the line says only that a preview fetch happened.
      const target = url.toString();
      const res: Response = await log.outbound(
        "user-link",
        () =>
          fetch(target, {
            redirect: "manual",
            signal: ctl.signal,
            headers: { accept: "text/html,application/xhtml+xml", "user-agent": "Mozilla/5.0 (compatible; TripLinkPreview/1.0)", "accept-language": "en" },
          }),
        { target: "link_preview", retry: hop },
      );
      if (res.status >= 300 && res.status < 400) {
        const loc: string | null = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        const next: URL | null = loc ? safeUrl(new URL(loc, url).toString(), own) : null;
        if (!next) return { ok: false };
        url = next;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false };
      }
      if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(res.headers.get("content-type") ?? "")) {
        await res.body?.cancel().catch(() => {});
        return { ok: false };
      }
      if (Number(res.headers.get("content-length") ?? 0) > MAX_DECLARED) {
        await res.body?.cancel().catch(() => {});
        return { ok: false };
      }
      return parsePreview(await readCapped(res), url);
    }
    return { ok: false }; // too many redirects
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Read at most `max` bytes; null when the body is larger. */
async function readBytes(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Fetch a page's picture under the same rules as the page. Null for anything unsafe, slow, too big or not a photo. */
export async function fetchPreviewImage(raw: string, own?: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  let url = safeUrl(raw, own);
  if (!url) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const target = url.toString();
      const res: Response = await log.outbound(
        "user-link",
        () => fetch(target, { redirect: "manual", signal: ctl.signal, headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif", "user-agent": "Mozilla/5.0 (compatible; TripLinkPreview/1.0)" } }),
        { target: "link_preview", retry: hop },
      );
      if (res.status >= 300 && res.status < 400) {
        const loc: string | null = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        const next: URL | null = loc ? safeUrl(new URL(loc, url).toString(), own) : null;
        if (!next) return null;
        url = next;
        continue;
      }
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!res.ok || !IMAGE_TYPES.test(type) || Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const bytes = await readBytes(res, MAX_IMAGE_BYTES);
      return bytes?.byteLength ? { bytes, type } : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const sha1Hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Keep the picture in R2 and return the app's own address for it; undefined when there is none to show. */
async function storeImage(files: FileStore | undefined, imageUrl: string | undefined, own: string): Promise<string | undefined> {
  if (!files || !imageUrl) return undefined;
  try {
    const hash = await sha1Hex(imageUrl);
    const key = imageKey(hash);
    if (!(await files.head(key))) {
      const img = await fetchPreviewImage(imageUrl, own);
      if (!img) return undefined;
      await files.put(key, img.bytes, { httpMetadata: { contentType: img.type } });
    }
    return previewImagePath(hash);
  } catch {
    return undefined; // the fetch is already on the log (outbound); a preview without a picture is still a preview
  }
}

const body = z.object({ url: z.string().trim().min(1).max(2000) });

export function registerLinkPreviewRoutes(app: App) {
  app.post("/link-preview", async (c) => {
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    if (!(await withinRateLimit(c.env.DB, `${c.get("email")}:link-preview`, PER_MINUTE))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many previews; try again in a minute");
    }
    const own = new URL(c.req.url).hostname;
    const url = safeUrl(/^https?:\/\//i.test(d.url) ? d.url : `https://${d.url}`, own);
    if (!url) return err(c, 400, "That link can't be previewed");
    const key = url.toString();
    // The row's name is the trip and the address (an address as written here never holds a space).
    const cached = `${currentTripId()} ${key}`;
    const now = Date.now();
    const hit = await c.env.DB.prepare("SELECT ok,title,description,image,site,fetched_at FROM link_previews WHERE url=?")
      .bind(cached)
      .first<{ ok: number; title: string | null; description: string | null; image: string | null; site: string | null; fetched_at: number }>();
    if (hit && now - hit.fetched_at < (hit.ok ? OK_TTL : MISS_TTL)) {
      // A row cached before pictures were kept here holds the site's own address: never hand that to the phone.
      const image = hit.image && isPreviewImagePath(hit.image) ? hit.image : undefined;
      return c.json<LinkPreview>({ ok: !!hit.ok, title: hit.title ?? undefined, description: hit.description ?? undefined, image, site: hit.site ?? undefined });
    }
    const p = await fetchPreview(key, own);
    // The picture is served from here, never from the site (privacy, and the page's image policy allows only 'self').
    p.image = p.ok ? await storeImage(hasFiles(c.env) ? tripFiles(c.env) : undefined, p.image, own) : undefined;
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO link_previews (url,ok,title,description,image,site,fetched_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM trips WHERE id=?)
         ON CONFLICT(url) DO UPDATE SET ok=excluded.ok, title=excluded.title, description=excluded.description, image=excluded.image, site=excluded.site, fetched_at=excluded.fetched_at`,
      ).bind(cached, p.ok ? 1 : 0, p.title ?? null, p.description ?? null, p.image ?? null, p.site ?? null, now, currentTripId()),
      c.env.DB.prepare("DELETE FROM link_previews WHERE fetched_at<?").bind(now - KEPT_MS),
    ]);
    return c.json(p);
  });

  // A stored preview picture. The name is a hash of the picture's address: only pictures this server chose to keep exist.
  app.get("/link-preview/img/:hash", async (c) => {
    const hash = c.req.param("hash");
    if (c.get("role") !== "traveler" || !IMG_HASH.test(hash) || !hasFiles(c.env)) return err(c, 404, "Not found");
    let obj = await tripFiles(c.env).get(imageKey(hash));
    // Pictures used to be kept for the whole engine; none is added there any more. One is served only to a trip whose idea names it.
    if (!obj && (await tripData().prepare("SELECT 1 AS x FROM backlog WHERE preview_image=? LIMIT 1").bind(previewImagePath(hash)).first())) obj = await sharedFiles(c.env).get(imageKey(hash));
    const type = obj?.httpMetadata?.contentType ?? "";
    if (!obj || !IMAGE_TYPES.test(type)) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: { "content-type": type, "content-length": String(obj.size), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
    });
  });
}
