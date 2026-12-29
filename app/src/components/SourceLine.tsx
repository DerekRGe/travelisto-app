import clsx from "clsx";
import { BookOpen, Camera, ExternalLink, Landmark, Lightbulb, Music2, Newspaper, Play, Users, type LucideIcon } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { slugForPath, useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import type { ItemSourceType } from "@/shared/schema";
import { withAssistantName } from "./AssistantName";
import { Avatar } from "./Avatar";
import { rosterNames } from "@/lib/roster";
import { ASSISTANT_NAME } from "@/lib/plan-people";

/** The fields of an item row that say where it came from (restaurants, shopping and experiences carry all of them). */
export interface SourceFields {
  /** A backlog id (`bl-…`) or a repo path (`research/food/michelin-guide.md`). */
  source?: string;
  source_type?: ItemSourceType;
  /** The original post or page, opened in a new tab. */
  source_url?: string;
  /** A traveler's name, or the assistant's (Robotita) */
  suggested_by?: string;
  /** ISO date it was added to the plan. */
  added_on?: string;
  reason?: string;
}

const ICONS: Record<ItemSourceType, LucideIcon> = {
  tiktok: Music2,
  instagram: Camera,
  youtube: Play,
  blog: Newspaper,
  official: Landmark,
  research: BookOpen,
  group: Users,
  idea: Lightbulb,
};

/** Rows made before `source_type` existed: what their `source` column already says. */
export function sourceTypeOf(item: SourceFields): ItemSourceType | undefined {
  if (item.source_type) return item.source_type;
  if (item.source?.startsWith("bl-")) return "idea";
  if (item.source && !/^https?:/.test(item.source)) return "research";
  return undefined;
}

const traveler = (name?: string) => (name && rosterNames().includes(name) ? name : undefined);

/** Rows found during planning, not sent by a traveler, name the assistant (Robotita, src/lib/assistant.ts: decided 2026-12-05). */
export const PLANNER_NAME = ASSISTANT_NAME;
/** Who to name in the sentence: the traveler who sent it, or the planner for a row no person submitted. */
const submitter = (name?: string) => traveler(name) ?? (name === ASSISTANT_NAME ? PLANNER_NAME : undefined);

const hostOf = (url?: string) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : undefined;
  } catch {
    return undefined;
  }
};

/** "Added by Casey on Sat 14 Nov via TikTok": who, when and by what means. */
export function sourceSentence(item: SourceFields, type: ItemSourceType | undefined): string | undefined {
  const s = t.explore.source;
  const date = item.added_on ? fmtDay(item.added_on) : undefined;
  const name = submitter(item.suggested_by);
  switch (type) {
    case "tiktok":
    case "instagram":
    case "youtube":
    case "blog":
      return s.addedVia(s.via[type], name, date);
    case "idea":
      return s.ideaFrom(name, date);
    case "research":
      return s.fromResearch(name, date);
    case "official": {
      const host = hostOf(item.source_url);
      return s.fromOfficial(host ? (host.endsWith("michelin.com") ? s.michelin : host) : s.anOfficialSource, name, date);
    }
    case "group":
      return s.fromGroup(date);
    default:
      return undefined;
  }
}

/** Used by the quiet links in the line: the same underlined style as the sheet's other small links. */
const LINK = "hit -my-1 inline-flex items-center gap-1 py-1 underline decoration-line-strong underline-offset-2 hover:text-ink";

/**
 * Where an item came from, in one quiet line: the kind of source, who sent it, a link to the original (new tab) and,
 * for an idea or a research page, a link into the app. "Why: …" follows when the row has a reason.
 *
 *   ♪ TikTok · (A) Blair · Open TikTok ↗ · See in Ideas
 *   Why: Locals queue here for the soup dumplings.
 *
 * Renders nothing when the row has neither a source nor a reason (a stop with no item, a hotel).
 */
export function SourceLine({ item, showWhy = true, className }: { item: SourceFields; showWhy?: boolean; className?: string }) {
  const { data } = useContent();
  const type = sourceTypeOf(item);
  const by = traveler(item.suggested_by);
  const src = item.source;
  const Icon = type ? ICONS[type] : undefined;
  const pageSlug = src && !/^bl-|^https?:/.test(src) ? slugForPath(data?.pages, src) : undefined;
  const pageTitle = pageSlug ? data?.pages.find((p) => p.slug === pageSlug)?.title : undefined;
  const external = item.source_url && /^https?:\/\//i.test(item.source_url) ? item.source_url : undefined;
  const why = showWhy ? item.reason : undefined;
  const s = t.explore.source;

  // "Added by Casey on Sat 14 Nov via TikTok": who, when, by what means. A row no traveler sent names the planner; only a traveler gets an avatar.
  const sentence = sourceSentence(item, type);
  const person = type && type !== "research" && type !== "official" && type !== "group" ? by : undefined;
  const bits: React.ReactNode[] = [];
  if (external)
    bits.push(
      <a key="open" href={external} target="_blank" rel="noreferrer" className={clsx(LINK, "font-medium text-ink-2")}>
        {s.open[type === "tiktok" || type === "instagram" || type === "youtube" ? type : "link"]} <ExternalLink size={12} aria-hidden />
      </a>,
    );
  if (src?.startsWith("bl-"))
    bits.push(
      <Link key="idea" to={`/backlog#${src}`} className={LINK}>
        {s.seeIdea}
      </Link>,
    );
  if (pageSlug)
    bits.push(
      <Link key="page" to={`/${pageSlug}`} className={LINK}>
        {pageTitle ?? s.researchPage}
      </Link>,
    );
  if (!sentence && !bits.length && !why) return null;
  return (
    <div className={clsx("space-y-1.5 text-xs text-ink-3", className)} data-testid="source-line">
      {sentence && Icon && (
        <p className="flex items-center gap-1.5 text-ink-2" aria-label={s.label}>
          {person ? <Avatar name={person} size={16} decorative /> : <Icon size={14} className="shrink-0 text-ink-3" aria-hidden />}
          <span>{withAssistantName(sentence, !traveler(item.suggested_by) && submitter(item.suggested_by) === PLANNER_NAME)}</span>
        </p>
      )}
      {bits.length > 0 && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{bits}</div>}
      {why && (
        <p className="text-sm leading-snug text-ink-2">
          <span className="font-semibold text-positive">{t.explore.sheet.why}</span>
          {why}
        </p>
      )}
    </div>
  );
}

/**
 * The same origin as a short, non-interactive chip for list rows: "TikTok · Blair", "Research", "Idea · Casey".
 * (A row is a button, so it can't hold a link; the sheet has them.)
 */
export function SourceChip({ item, className }: { item: SourceFields; className?: string }) {
  const type = sourceTypeOf(item);
  if (!type) return null;
  const Icon = ICONS[type];
  const by = type === "group" ? undefined : submitter(item.suggested_by);
  return (
    <span className={clsx("inline-flex min-w-0 items-center gap-1 whitespace-nowrap", className)} title={t.explore.source.chipTitle(t.explore.source.types[type], by)}>
      <Icon size={12} aria-hidden className="shrink-0" />
      <span className="truncate">{by ? `${t.explore.source.types[type]} · ${by}` : t.explore.source.types[type]}</span>
    </span>
  );
}
