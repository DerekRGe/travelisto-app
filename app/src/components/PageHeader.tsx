import { HelpTip } from "@/components/ui/HelpTip";
import { t } from "@/i18n";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ClampText } from "@/components/ClampText";
import type { ReactNode } from "react";
import type { PageWordKey } from "@/shared/page-words";
import { HeroArt } from "./Motif";
import { LocalWord, usePageWord } from "./PageWord";

/**
 * Page title block used by every page.
 *   <PageHeader word="hotels" title="Hotels" lede="…" actions={<button/>} />
 * `word` names the page whose word in the trip's local script stands beside the title, when the trip has one (PageWord.tsx);
 * `zh` is that text itself (a town's own name). One per page, small and quiet. The title says where you are: nothing sits above it. On phones the lede clamps to
 * two lines (phoneLede="line": one; "hide": none, for the Explore lists), so
 * the content starts sooner; "full" keeps a lede whole where it is the page's one promise (Documents: it works without signal).
 * `art={false}` leaves out the faint drawing where the page draws its own (an empty state's).
 */
export function PageHeader({
  title,
  word,
  zh,
  lede,
  about,
  phoneLede = "clamp",
  actions,
  meta,
  art = true,
  className,
}: {
  title: ReactNode;
  word?: PageWordKey;
  zh?: string;
  /** Something to read on the page itself: a day's date, a town's summary, "40 days to go". */
  lede?: ReactNode;
  /** What the page is for. Behind a "?" beside the title, so the page opens on its content, not on a paragraph about it. */
  about?: string;
  /** Phones only: clamp to two lines (default), one "line", or "hide". Laptops always show it in full. */
  phoneLede?: "clamp" | "line" | "hide" | "full";
  actions?: ReactNode;
  meta?: ReactNode;
  art?: boolean;
  className?: string;
}) {
  const clear = useSwitch("clear-pages");
  const pageWord = usePageWord(word);
  const local = zh || pageWord;
  const read = clear ? lede : (lede ?? about);
  return (
    <header className={clsx("relative mb-5 pt-1 sm:mb-8 sm:pt-2", className)}>
      {/* The motif sits where the actions go: a button drawn over it looks like a stray sticker. */}
      {!actions && art && <HeroArt className="absolute -top-2 right-0 hidden w-40 text-ink opacity-[0.07] sm:block" />}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <h1 className="font-display text-display leading-[1.1] font-medium tracking-tight text-ink sm:text-hero">
            {local && <LocalWord className="mr-2.5 align-[0.12em] text-lead text-accent sm:text-display">{local}</LocalWord>}
            {title}
          </h1>
          {clear && about && <HelpTip label={t.common.aboutPage}>{about}</HelpTip>}
        </div>
        {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {read &&
        (phoneLede === "hide" || phoneLede === "full" || typeof read !== "string" ? (
          <p
            className={clsx(
              "mt-2 max-w-lg text-copy leading-relaxed text-ink-2 sm:mt-3 sm:line-clamp-none",
              phoneLede === "hide" ? "hidden sm:block" : phoneLede === "full" ? "" : phoneLede === "line" ? "line-clamp-1" : "line-clamp-2",
            )}
          >
            {read}
          </p>
        ) : (
          // Clamped on phones with "Show more"; full on wider screens.
          <ClampText
            lines={phoneLede === "line" ? 1 : 2}
            className="mt-2 max-w-lg text-copy leading-relaxed text-ink-2 sm:mt-3"
            textClassName="sm:line-clamp-none"
            buttonClassName="text-sm"
          >
            {read}
          </ClampText>
        ))}
      {meta && <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">{meta}</div>}
    </header>
  );
}

/**
 * Section heading inside a page: <SectionTitle aside={…}>Shortlist</SectionTitle>
 * `zh` is accepted for older callers but no longer rendered.
 */
export function SectionTitle({ children, aside, id }: { /** @deprecated ignored */ zh?: string; children: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div id={id} className="mb-3 mt-10 flex items-baseline justify-between gap-3 first:mt-0">
      <h2 className="font-display text-xl font-medium text-ink">{children}</h2>
      {aside && <div className="text-sm text-ink-3">{aside}</div>}
    </div>
  );
}
