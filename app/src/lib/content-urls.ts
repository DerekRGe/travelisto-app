import { lang, type Lang } from "@/i18n";
import { viewingAsFamily } from "./view-as";
import { tripSettings } from "@/shared/trip-settings";

/** The remembered identity (people-session.ts owns it). Read here too, because the plan loads before React starts. */
export const identityKey = () => `${tripSettings().storagePrefix}:identity:v2`;
/** Before identities had their own key, the role was in the cached state. */
export const legacyIdentityKey = () => `${tripSettings().storagePrefix}:people-state:v1`;
/** Sent when the role isn't known yet. The service worker neither reads nor writes a cached plan for it (vite.config.ts). */
export const UNCONFIRMED_HEADER = "x-content-role";

/** Which plan this device should ask for: a remembered family account or the "View as family" preview get the family file. */
export type ContentAudience = "traveler" | "family" | "unknown";

/** The role remembered on this device. A "View as family" preview doesn't change it. */
export function rememberedRole(): "traveler" | "family" | "unknown" {
  try {
    const raw = localStorage.getItem(identityKey());
    if (raw) return (JSON.parse(raw) as { me?: { role?: string } }).me?.role === "family" ? "family" : "traveler";
    const legacy = localStorage.getItem(legacyIdentityKey());
    const me = legacy ? (JSON.parse(legacy) as { state?: { me?: { email?: string; role?: string } } }).state?.me : null;
    if (me?.email) return me.role === "family" ? "family" : "traveler";
  } catch {
    // Storage blocked or corrupt: unknown, so the answer is not cached.
  }
  return "unknown";
}

/** True only when storage answered and holds no identity of any age. Corrupt or blocked storage proves nothing. */
export function definitelySignedOut(): boolean {
  try {
    return localStorage.getItem(identityKey()) === null && localStorage.getItem(legacyIdentityKey()) === null;
  } catch {
    return false;
  }
}

export const contentAudience = (): ContentAudience => (viewingAsFamily() ? "family" : rememberedRole());

/**
 * Where the plan files are for a language. English has no prefix; translations are written at deploy
 * time into /content/<lang>/ (scripts/translate-content.ts), and the worker picks the private part's.
 * Family and traveler plans are different URLs, so they live in different offline caches (`content-family`, `content-traveler`).
 */
export function contentUrls(l: Lang = lang(), audience: ContentAudience = contentAudience()) {
  const dir = l === "en" ? "/content" : `/content/${l}`;
  return { content: `${dir}/${audience === "family" ? "family" : "content"}.json`, pages: `${dir}/pages.json`, private: l === "en" ? "/api/plan/private" : `/api/plan/private?lang=${l}` };
}

// In-memory reset, so the offline clean-up and the people layer can reach content.ts without importing it (it imports them).
type Listener = () => void;
const resets = new Set<Listener>();
const audienceChanges = new Set<Listener>();
export const onContentReset = (f: Listener) => void resets.add(f);
export const onContentAudienceChange = (f: Listener) => void audienceChanges.add(f);
/** Drop the plan held in memory (the account or role changed). Whatever was still loading is ignored. */
export const resetContentResources = () => resets.forEach((f) => f());
/** The remembered identity changed: load the right plan file if that changes which one it is. */
export const notifyContentAudience = () => audienceChanges.forEach((f) => f());

type PublishedListener = (publishedAt: string) => void;
const publishes = new Set<PublishedListener>();
export const onPlanPublished = (f: PublishedListener) => void publishes.add(f);
/** /api/state said when the trip's current plan was published (someone else, or the routine, may have just published it). */
export const notePlanPublished = (publishedAt: string) => publishes.forEach((f) => f(publishedAt));
