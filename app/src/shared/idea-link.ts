/** What a pasted link tells about an idea, by its address alone. The app and the Worker both sort a link idea with this. */
import type { BacklogType } from "./api";

/** Add https:// when someone pastes "tiktok.com/…". Returns undefined for junk. */
export function normalizeUrl(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const withProto = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withProto);
    if (!u.hostname.includes(".")) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

/** Guess a backlog type from a pasted link. */
export function detectType(raw: string): BacklogType | null {
  const s = normalizeUrl(raw);
  if (!s) return null;
  const u = new URL(s);
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  if (host.endsWith("tiktok.com")) return "tiktok";
  // Posts and videos nobody has read yet: a neutral kind until triage knows what the link is.
  if (/(^|\.)(instagram\.com|youtube\.com|youtu\.be)$/.test(host)) return "link";
  if (/restaurant|dining|food/i.test(u.pathname)) return "restaurant";
  if (/(^|\.)(booking|agoda|airbnb|hotels)\.com$/.test(host)) return "hotel";
  if (host.endsWith("trip.com") || host.endsWith("ctrip.com")) {
    if (/things-to-do|attraction|tour|ticket|activity/i.test(u.pathname)) return "experience";
    if (/restaurant|dining/i.test(u.pathname)) return "restaurant";
    return "hotel";
  }
  return null;
}
