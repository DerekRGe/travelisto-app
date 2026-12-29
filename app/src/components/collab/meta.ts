import { BedDouble, Compass, Lightbulb, Link2, Music2, PencilLine, Pin, ShoppingBag, Utensils, type LucideIcon } from "lucide-react";
import type { Tone } from "@/components/IconTile";
import { t } from "@/i18n";
import type { BacklogStatus, BacklogType } from "@/shared/api";
import { detectType, normalizeUrl } from "@/shared/idea-link";

export { detectType, normalizeUrl };

/** List tiles: the plan's own kind icons and tones where there is one (hotel, restaurant…). */
const TYPE_TILE: Record<BacklogType, { icon: LucideIcon; tone: Tone }> = {
  tiktok: { icon: Music2, tone: "ink" },
  idea: { icon: Lightbulb, tone: "sand" },
  restaurant: { icon: Utensils, tone: "clay" },
  hotel: { icon: BedDouble, tone: "gold" },
  experience: { icon: Compass, tone: "teal" },
  shopping: { icon: ShoppingBag, tone: "plum" },
  change: { icon: PencilLine, tone: "blue" },
  other: { icon: Pin, tone: "sand" },
  link: { icon: Link2, tone: "sand" },
};

/** Label (in the current language), list tile and hint for an idea type. Unknown types read as "other". */
export function typeMeta(type: BacklogType): { label: string; hint: string; icon: LucideIcon; tone: Tone } {
  const key = Object.hasOwn(TYPE_TILE, type) ? type : "other";
  return { ...t.collab.types[key], ...TYPE_TILE[key] };
}

const STATUS_TONE: Record<BacklogStatus, { tone: string; soft: string }> = {
  new: { tone: "var(--accent-text)", soft: "var(--accent-soft)" },
  triaging: { tone: "var(--highlight)", soft: "var(--highlight-soft)" },
  question: { tone: "var(--accent-text)", soft: "var(--accent-soft)" },
  "needs-local": { tone: "var(--highlight)", soft: "var(--highlight-soft)" },
  "needs-owner": { tone: "var(--highlight)", soft: "var(--highlight-soft)" },
  "in-changeset": { tone: "var(--highlight)", soft: "var(--highlight-soft)" },
  accepted: { tone: "var(--positive)", soft: "var(--positive-soft)" },
  done: { tone: "var(--positive)", soft: "var(--positive-soft)" },
  declined: { tone: "var(--ink-3)", soft: "var(--sunken)" },
};

/**
 * Plain-language label and colours for a stored status (the DB values don't change). Unknown ones read as "new".
 * The flow: drop an idea → it's worked into the plan (automatically once triage automation is on;
 * big changes wait for the trip owner) → all three of us approve.
 */
export function statusMeta(status: BacklogStatus): { label: string; tone: string; soft: string } {
  const key = Object.hasOwn(STATUS_TONE, status) ? status : "new";
  return { label: t.collab.statuses[key], ...STATUS_TONE[key] };
}

/** Video id from tiktok.com/@user/video/<id>; null for short links (vm.tiktok.com, /t/…). */
export function tiktokVideoId(raw: string): string | null {
  const s = normalizeUrl(raw);
  if (!s) return null;
  const u = new URL(s);
  if (!u.hostname.toLowerCase().endsWith("tiktok.com")) return null;
  return u.pathname.match(/\/video\/(\d{8,25})/)?.[1] ?? null;
}
export function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return raw;
  }
}

/** Pull the first link out of free text: "look at this https://… so good" -> { url, rest }. */
export function splitLink(text: string): { url?: string; rest: string } {
  const m = text.match(/https?:\/\/\S+|(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|cn|net|org|io|ly|me|co|hk|tw)(?:\/\S*)?/i);
  if (!m) return { rest: text.trim() };
  const url = normalizeUrl(m[0]);
  if (!url) return { rest: text.trim() };
  const rest = (text.slice(0, m.index) + " " + text.slice((m.index ?? 0) + m[0].length)).replace(/[ \t]+/g, " ").trim();
  return { url, rest };
}

/** A title nobody had to type: the first line of the text, or "TikTok from Blair". */
export function deriveTitle(type: BacklogType, rest: string, author: string | undefined, url?: string): string {
  const first = rest.split(/\n/)[0].trim();
  if (first) return first.length > 100 ? `${first.slice(0, 100).replace(/\s+\S*$/, "")}…` : first;
  if (type === "idea" || type === "other" || type === "link") return url ? t.collab.derivedLinkTitle(hostOf(url), author) : t.collab.derivedTitle(typeMeta("idea").label, author);
  return t.collab.derivedTitle(typeMeta(type).label, author);
}

/** The longest idea title the server stores, and the longest text the idea field takes. */
export const IDEA_TITLE_MAX = 200;
export const IDEA_TEXT_MAX = 5000;

/**
 * What someone typed, as an idea's title and body. Short text is the title alone. Longer text keeps every word
 * in the body, under a title made from its first line: a title is never the only home of text it had to cut.
 */
export function ideaText(typed: string): { title: string; body?: string } {
  if (typed.length <= IDEA_TITLE_MAX) return { title: typed };
  const first = typed.split("\n")[0].trim();
  const title = first && first.length <= IDEA_TITLE_MAX ? first : `${typed.slice(0, IDEA_TITLE_MAX - 1).trimEnd()}…`;
  return { title, body: typed };
}
