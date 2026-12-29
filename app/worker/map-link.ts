/**
 * POST /api/map-link { link }: where a pasted map link points, as coordinates (WGS-84).
 *
 * Most links carry their coordinates and are read as they are (src/shared/map-link.ts, no network). A short link (maps.app.goo.gl,
 * goo.gl/maps, surl.amap.com, maps.apple/…) carries none: its redirects are followed here, by hand, so the phone never contacts the
 * map service and the person's address is not sent to it.
 *
 * Safety (the address is chosen by the caller): only a short link of a known map service is ever fetched; every hop (the first
 * included) must be https on the default port with no credentials and a host on the allowlist (`redirectTarget`), at most MAX_HOPS
 * hops, TIMEOUT_MS in all, no body is read (only the `Location` header and the final address), and nothing but coordinates is
 * returned: never a page's text. A link that cannot be resolved is `{ ok: false }`, never an error: the app saves the item anyway.
 */
import { z } from "zod";
import type { App } from "./env";
import { err, parse } from "./http";
import { log } from "./log";
import { withinRateLimit } from "./ratelimit";
import { isShortMapLink, linkIn, type MapLinkAnswer, readMapLink, redirectTarget } from "../src/shared/map-link";

const MAX_HOPS = 4;
const TIMEOUT_MS = 3000;
const PER_MINUTE = 30;

/** Follow a short link's redirects to the first address that carries coordinates. */
export async function resolveShortLink(start: string, fetcher: typeof fetch = fetch): Promise<MapLinkAnswer> {
  let url = redirectTarget(start);
  if (!url) return { ok: false };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const target = url.toString();
      // The link is a person's: the log line names the service and the hop, never the address.
      const res: Response = await log.outbound("map-link", () => fetcher(target, { method: "GET", redirect: "manual", signal: ctl.signal, headers: { accept: "text/html", "user-agent": "Mozilla/5.0 (compatible; TripMapLink/1.0)" } }), { target: "map_link", retry: hop });
      await res.body?.cancel().catch(() => {});
      const loc = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!loc) return { ok: false };
      // The address it points to may be the answer (its coordinates are in it) whether or not it may be fetched.
      let next: string;
      try {
        next = new URL(loc, url).toString();
      } catch {
        return { ok: false };
      }
      const hit = readMapLink(next);
      if (hit) return { ok: true, lat: hit.lat, lng: hit.lng, from: hit.from, resolved: true };
      const allowed = redirectTarget(next);
      if (!allowed) return { ok: false };
      url = allowed;
    }
    return { ok: false };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** The answer for a pasted text: read as it is, else (a known short link only) followed. */
export async function locate(text: string, fetcher?: typeof fetch): Promise<MapLinkAnswer> {
  const direct = readMapLink(text);
  if (direct) return { ok: true, lat: direct.lat, lng: direct.lng, from: direct.from };
  const link = linkIn(text);
  if (!link || !isShortMapLink(link)) return { ok: false };
  return resolveShortLink(link, fetcher);
}

const body = z.object({ link: z.string().trim().min(1).max(2000) });

export function registerMapLinkRoutes(app: App) {
  app.post("/map-link", async (c) => {
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    if (!(await withinRateLimit(c.env.DB, `${c.get("email")}:map-link`, PER_MINUTE))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many map links; try again in a minute");
    }
    return c.json<MapLinkAnswer>(await locate(d.link), 200, { "cache-control": "no-store" });
  });
}
