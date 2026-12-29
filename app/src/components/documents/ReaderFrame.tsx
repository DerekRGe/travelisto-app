/**
 * The reader frame (roadmap F.5; the one new part of docs/evidence/F.2/reader.md): the bars around a well of pages.
 *
 * - On a phone, a full-screen page of its own: a top bar (Back, a word, and the title) and a bottom bar (where you are, the language,
 *   Share). The app's header and tab bar are not drawn on this page (app/Shell.tsx), so the page gets the screen.
 * - On a laptop, inside the app frame beside the sidebar: one bar at the top of the main column (Back, the title, the page, the
 *   language, Download and Print).
 *
 * Both bars use the header's look (translucent paper with blur, a hairline). The well is `--sunken`; it is the scrolling region and
 * takes focus first, so Page Up, Page Down and Space move through the pages.
 */
import clsx from "clsx";
import { ArrowLeft } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Link } from "react-router";

export interface ReaderBack {
  to: string;
  label: string;
  /** Going back to where the person was reading: the page keeps its place (as leaving Settings does). */
  restore?: boolean;
}

export function ReaderFrame({
  wide,
  back,
  title,
  titleLang,
  position,
  positionLabel,
  controls,
  hasControls = true,
  wellRef,
  wellLabel,
  children,
}: {
  wide: boolean;
  back: ReaderBack;
  title: string;
  titleLang?: string;
  /** "3 of 12" on a phone, "Page 3 of 12" on a laptop; empty before the page count is known. */
  position: string;
  /** "Page 3 of 12", for screen readers, said after a pause. */
  positionLabel: string;
  /** The language switch, then Share (phone) or Download and Print (laptop). */
  controls: ReactNode;
  /** Whether `controls` holds anything (the phone's bottom bar is left out when it holds nothing and no page is known). */
  hasControls?: boolean;
  wellRef: Ref<HTMLDivElement>;
  wellLabel: string;
  children: ReactNode;
}) {
  const backLink = (
    <Link
      to={back.to}
      state={back.restore ? { restored: true } : undefined}
      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-1 text-sm text-ink-3 transition-colors duration-(--motion-fast) hover:text-ink"
    >
      <ArrowLeft size={16} aria-hidden />
      <span>{back.label}</span>
    </Link>
  );
  const position_ = (
    <p className={clsx("shrink-0 tabular-nums", wide ? "text-meta text-ink-2" : "text-sm text-ink-2")}>
      <span aria-hidden>{position}</span>
      <span className="sr-only" aria-live="polite">
        {positionLabel}
      </span>
    </p>
  );
  const well = (
    <div
      ref={wellRef}
      tabIndex={0}
      role="region"
      aria-label={wellLabel}
      // The route's focus lands here, so Space, Page Down and the arrows move through the pages at once (F.8); a keyboard sees an
      // inset ring, the 2 px accent outline drawn inside the well's edge.
      data-route-focus=""
      className="relative min-h-0 flex-1 touch-pan-x touch-pan-y overflow-auto overscroll-contain bg-sunken outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      {children}
    </div>
  );

  if (wide)
    return (
      <div className="fixed top-[var(--dev-bar-h,0px)] right-0 bottom-0 left-(--sidebar-w) z-40 flex flex-col bg-sunken">
        <div className="border-b border-line/70 bg-paper/85 backdrop-blur-md">
          <div className="flex h-16 items-center gap-4 px-6">
            {backLink}
            {title ? (
              <h1 lang={titleLang} title={title} className="min-w-0 flex-1 truncate font-display text-xl font-medium text-ink">
                {title}
              </h1>
            ) : (
              <span className="flex-1" />
            )}
            {position_}
            <div className="flex shrink-0 items-center gap-2">{controls}</div>
          </div>
        </div>
        {well}
      </div>
    );

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-sunken">
      <div className="border-b border-line/70 bg-paper/85 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="flex h-14 items-center gap-2 pr-4 pl-3">
          {backLink}
          {title ? (
            <h1 lang={titleLang} className="line-clamp-2 min-w-0 flex-1 text-sm leading-tight font-semibold text-ink [overflow-wrap:anywhere]">
              {title}
            </h1>
          ) : (
            <span className="flex-1" />
          )}
        </div>
      </div>
      {well}
      {/* The bottom bar only when it has something to hold: an empty band reads as broken (failed, not available, opening). */}
      {(position || hasControls) && (
      <div className="border-t border-line bg-paper/90 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-md">
        <div className="flex h-14 items-center gap-3 px-4">
          {position_}
          <div className="ml-auto flex items-center gap-2">{controls}</div>
        </div>
      </div>
      )}
    </div>
  );
}

/** A message at the top of the well, in the notice look (`StalePlanNotice`): sunken, 12 px corners, 14 px ink-2, an icon. */
export function ReaderNotice({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="mx-auto mt-2 flex w-[calc(100%-1rem)] max-w-[52rem] flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-paper px-4 py-3 text-sm text-ink-2">
      <span className="shrink-0 text-ink-3">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}
