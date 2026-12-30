/**
 * "New in Explore" on Home (decided 2026-12-10): one row for each Explore list that holds options planning help found on the trip's own
 * sites to search and this person has not looked at yet. Each row says how many, names one or two, and opens that list, where the new
 * ones come first under a "New" mark. It asks for the one thing that moves an option towards the plan: a reaction.
 *
 *   <NewInExplore />            planning and the final week: a titled card, a row per list
 *   <NewInExplore compact />    during the trip: one quiet link row, the counts only
 *
 * A row goes once this person has seen or reacted to every option in it (src/shared/explore-new.ts: seen is each option's card on
 * screen, not the list opened, so a row counts down to what a filter or a closed group still hides); with no row there is no
 * card. Travelers and owners only, and never after the trip: nothing is left to react to then (each phase's Home decides where it sits).
 */
import clsx from "clsx";
import { ChevronRight, Hotel, type LucideIcon, ShoppingBag, Sparkles, UtensilsCrossed } from "lucide-react";
import { Link } from "react-router";
import { EXPLORE_HUB } from "@/app/nav";
import { SectionTitle } from "@/components/PageHeader";
import { t } from "@/i18n";
import { type NewOption, useNewInExplore } from "@/lib/explore-new";
import { DISCOVER_NEW_DAYS } from "@/shared/discovery";
import { DISCOVER_ITEM_KINDS, type DiscoverItemKind } from "@/shared/trip-sources";

/** Each list's page and icon, as the navigation has them (app/nav.ts). */
const LISTS: Record<DiscoverItemKind, { to: string; icon: LucideIcon }> = {
  restaurant: { to: "/food", icon: UtensilsCrossed },
  experience: { to: "/experiences", icon: Sparkles },
  shop: { to: "/shopping", icon: ShoppingBag },
  hotel: { to: "/hotels", icon: Hotel },
};
/** The rows follow the order of Explore's own lists. */
const ORDER: DiscoverItemKind[] = ["restaurant", "experience", "shop", "hotel"].filter((k): k is DiscoverItemKind => (DISCOVER_ITEM_KINDS as readonly string[]).includes(k));
const WEEK_MS = 7 * 24 * 3_600_000;

/** "Corner Noodles, Quay Bakery and 2 more · found this week" */
function detail(options: readonly NewOption[], now: number): string {
  const h = t.home.newPlaces;
  const names = options.map((o) => o.name).filter(Boolean);
  const said = names.length ? h.names(names.slice(0, 2), names.length - Math.min(2, names.length)) : "";
  const when = options.every((o) => now - Date.parse(o.at) < WEEK_MS) ? h.thisWeek : h.lately(DISCOVER_NEW_DAYS);
  return [said, when].filter(Boolean).join(" · ");
}

export function NewInExplore({ compact = false, plain = false, className }: { compact?: boolean; /** With no card round the list (planning, `quiet-home`): it is news, not something that waits for an answer. */ plain?: boolean; className?: string }) {
  const mine = useNewInExplore();
  const rows = ORDER.filter((k) => mine[k].length > 0);
  if (!rows.length) return null;
  const h = t.home.newPlaces;

  if (compact) {
    // During the trip Home is about today: one row, the counts, the way in.
    const to = rows.length === 1 ? LISTS[rows[0]].to : EXPLORE_HUB;
    return (
      <Link to={to} className={`card press group flex min-h-16 items-center gap-3.5 p-4 transition-colors duration-(--motion-fast) hover:border-line-strong ${className ?? ""}`} data-testid="new-in-explore">
        <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-sunken text-ink-2" aria-hidden>
          <Sparkles size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-ink">{h.title}</span>
          <span className="mt-0.5 block text-meta leading-snug font-medium text-pretty text-highlight tabular-nums">{rows.map((k) => h.kinds[k](mine[k].length)).join(" · ")}</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
      </Link>
    );
  }

  const now = Date.now();
  return (
    <section aria-labelledby="home-new-in-explore" className={className} data-testid="new-in-explore">
      <SectionTitle id="home-new-in-explore">{h.title}</SectionTitle>
      <div className={plain ? "plain-list" : "card overflow-hidden"}>
        <ul className="divide-y divide-line">
          {rows.map((k) => {
            const Icon = LISTS[k].icon;
            return (
              <li key={k}>
                <Link to={LISTS[k].to} className={clsx("group flex min-h-14 items-center gap-3 py-3 transition-colors duration-(--motion-fast)", !plain && "px-4 hover:bg-sunken")}>
                  <Icon size={18} className="shrink-0 text-accent" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-copy font-medium text-ink tabular-nums">{h.kinds[k](mine[k].length)}</span>
                    <span className="line-clamp-2 block text-meta leading-snug text-ink-3">{detail(mine[k], now)}</span>
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
        <p className={clsx("border-t border-line py-3 text-sm text-pretty text-ink-2", !plain && "px-4")}>{h.nudge}</p>
      </div>
    </section>
  );
}
