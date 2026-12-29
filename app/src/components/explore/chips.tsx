/** Small presentational pieces shared by the Explore pages (food, experiences, shopping, destinations). */
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import {
  AlertTriangle,
  CalendarDays,
  CalendarClock,
  CookingPot,
  Flame,
  Gem,
  Mountain,
  Soup,
  Star,
  Utensils,
  UtensilsCrossed,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { Restaurant } from "@/shared/schema";
import type { QuoteBasis } from "@/shared/api";
import { t } from "@/i18n";
import { daysBetween, fmtDate, tripToday, weekday } from "@/lib/dates";
import { useMoney } from "@/lib/currency";
import { usePeople } from "@/lib/people";
import { parseEstimate } from "@/lib/quotes";
import type { Tone } from "../IconTile";
import { QuoteMetric } from "../quotes/PriceBlock";
import { CJK_IDEOGRAPHS, cjk } from "@/lib/cjk";

/** Amber warning chip (heights, seafood, dairy, urgent booking). Works in light and dark. */
export function WarnChip({ icon, children, className, title }: { icon?: ReactNode; children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={clsx("inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs leading-snug font-semibold", className)}
      style={{
        background: "color-mix(in oklab, var(--caution) 17%, var(--card))",
        color: "var(--warn-text)",
        boxShadow: "inset 0 0 0 1px color-mix(in oklab, var(--caution) 38%, transparent)",
      }}
    >
      {icon ?? <AlertTriangle size={12} aria-hidden />}
      <span className="min-w-0">{children}</span>
    </span>
  );
}

export function HeightsChip({ note }: { note: string }) {
  return (
    <div className="rounded-lg px-3 py-2 text-meta leading-snug" style={{ background: "color-mix(in oklab, var(--caution) 13%, var(--card))" }}>
      <WarnChip icon={<Mountain size={12} aria-hidden />}>{t.explore.heights}</WarnChip>
      <span className="ml-2 text-ink-2">{note}</span>
    </div>
  );
}

/** "Fri 13 Nov" style link to the itinerary day page. */
export function DayLink({ date, meal, time }: { date: string; meal?: string; time?: string }) {
  return (
    <Link to={`/itinerary/${date}`} className="hit -my-1 inline-flex items-center gap-1.5 py-1 underline decoration-line-strong underline-offset-2 hover:decoration-accent">
      <CalendarDays size={14} className="text-ink-3" aria-hidden />
      {weekday(date)} {fmtDate(date)}
      {(meal || time) && <span className="text-ink-3">· {[meal, time].filter(Boolean).join(" ")}</span>}
    </Link>
  );
}

// ---------------------------------------------------------------- restaurants
/**
 * Tier = what kind of place it is, so it's neutral (text on --sunken). Colour is
 * kept for state (positive) and warnings (amber); only the Michelin stars keep the
 * guide's own red. `icon`/`tone` drive the card's leading tile.
 */
type TierWord = Exclude<keyof typeof t.explore.tiers, "starsTitle">;
/** `rest` plus a tier label that is looked up in the current language when read (a getter: never spread it). */
const word = <T extends { id?: string; tiers?: Restaurant["tier"][]; icon?: LucideIcon; tone?: Tone }>(key: TierWord, rest: T) => ({
  get label() {
    return t.explore.tiers[key];
  },
  ...rest,
});
const TIER: Record<Restaurant["tier"], { label: string; stars?: boolean; icon: LucideIcon; tone: Tone }> = {
  "michelin-3": { label: "★★★", stars: true, icon: Star, tone: "red" },
  "michelin-2": { label: "★★", stars: true, icon: Star, tone: "red" },
  "michelin-1": { label: "★", stars: true, icon: Star, tone: "red" },
  bib: word("bib", { icon: UtensilsCrossed, tone: "gold" }),
  "michelin-selected": word("michelinSelected", { icon: Utensils, tone: "gold" }),
  "black-pearl": word("blackPearl", { icon: Gem, tone: "ink" }),
  "must-eat": word("mustEat", { icon: Flame, tone: "clay" }),
  "street-food": word("streetFood", { icon: Soup, tone: "plum" }),
  local: word("local", { icon: CookingPot, tone: "sand" }),
};

/** Tier choices for the Food filter (in this order); the three Michelin star levels are one choice. */
export const TIER_FACETS: { id: string; label: string; tiers: Restaurant["tier"][] }[] = [
  word("stars", { id: "stars", tiers: ["michelin-1", "michelin-2", "michelin-3"] }),
  word("blackPearl", { id: "black-pearl", tiers: ["black-pearl"] }),
  word("bib", { id: "bib", tiers: ["bib"] }),
  word("michelinSelected", { id: "michelin-selected", tiers: ["michelin-selected"] }),
  word("mustEat", { id: "must-eat", tiers: ["must-eat"] }),
  word("streetFood", { id: "street-food", tiers: ["street-food"] }),
  word("local", { id: "local", tiers: ["local"] }),
];

/** The leading tile for a restaurant, by tier. */
export const tierTile = (tier: Restaurant["tier"]) => TIER[tier] ?? { icon: Utensils, tone: "sand" as Tone };

export function TierBadge({ tier }: { tier: Restaurant["tier"] }) {
  const m = TIER[tier];
  if (!m) return null;
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
        m.stars ? "text-white" : "bg-sunken text-ink-2",
      )}
      style={m.stars ? { background: "var(--award)" } : undefined}
      title={m.stars ? t.explore.tiers.starsTitle(m.label.length) : undefined}
    >
      {m.label}
    </span>
  );
}

/** "Peking duck 北京烤鸭" -> English + Chinese parts. */
export function splitDish(d: string): { en: string; zh: string } {
  const i = d.search(cjk([CJK_IDEOGRAPHS]));
  if (i < 0) return { en: d.trim(), zh: "" };
  return { en: d.slice(0, i).trim(), zh: d.slice(i).trim() };
}

export const parseDishes = (s?: string) => (s ? s.split(";").map((x) => x.trim()).filter(Boolean) : []);

export function DishChip({ dish, className }: { dish: string; className?: string }) {
  const { en, zh } = splitDish(dish);
  return (
    <span className={clsx("inline-flex max-w-full items-baseline gap-1.5 rounded-full bg-sunken px-2.5 py-1 text-meta leading-tight text-ink", className)}>
      {en && <span>{en}</span>}
      {zh && <span lang={tripSettings().localScript?.lang} className="zh text-ink-2">{zh}</span>}
    </span>
  );
}

export function DishChips({ dishes }: { dishes?: string }) {
  const list = parseDishes(dishes);
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {list.map((d) => (
        <DishChip key={d} dish={d} />
      ))}
    </div>
  );
}

/** Derive warning flags from the free-text dietary_notes (English, or the Spanish translation). */
export function dietFlags(notes?: string): { seafood: boolean; dairy: boolean } {
  const n = notes ?? "";
  const seafood = /seafood|fish|shrimp|mariscos?|pescados?|camar[oó]n|camarones/i.test(n) && !/\bno seafood\b|\bsin mariscos\b/i.test(n);
  const dairy =
    /dairy|lactose|milk|cheese|cream|l[aá]cteos?|lactosa|leche|queso|crema/i.test(n) &&
    !/dairy[- ]free|no dairy|dairy unlikely|sin l[aá]cteos|sin lactosa|poco probable.{0,20}l[aá]cteos|l[aá]cteos.{0,20}poco probable/i.test(n);
  return { seafood, dairy };
}

// ---------------------------------------------------------------- card face
/** Book-by date within 14 days, bookable now, and not booked yet. */
export function isUrgent(bookBy?: string, opts: { booked?: boolean; opens?: string } = {}) {
  if (!bookBy || opts.booked) return false;
  const today = tripToday();
  if (opts.opens && daysBetween(today, opts.opens) > 0) return false;
  return daysBetween(today, bookBy) <= 14;
}

/** Amber "Book by 10 Nov" for the card face (only when urgent). */
export function UrgentChip({ bookBy }: { bookBy: string }) {
  return <WarnChip icon={<CalendarClock size={12} aria-hidden />}>{t.explore.bookBy(fmtDate(bookBy))}</WarnChip>;
}

/**
 * The price on a card: the latest real quote, else "Free", else the estimate.
 * Pennies (Jingshan's €2) show in yuan rather than "~A$0".
 *   <PriceMetric targetId={e.id} price={e.price_local_pp} />
 */
export function PriceMetric({ targetId, price, basis = "per_person" }: { targetId: string; price?: string; basis?: QuoteBasis }) {
  const people = usePeople();
  const estimate = parseEstimate(price, basis);
  if (!people.latestQuote(targetId)) {
    if (/^\s*free\b/i.test(price ?? "")) return <span className="text-ink-2">{t.explore.free}</span>;
    if (estimate && (estimate.hi ?? estimate.lo) < 5) return <span className="text-ink-3">{estimate.text}</span>;
  }
  return <QuoteMetric targetId={targetId} estimate={estimate} />;
}

/** Whether a card has any price to show. */
export const hasPrice = (price?: string) => /^\s*free\b/i.test(price ?? "") || !!parseEstimate(price, "per_person");

// ---------------------------------------------------------------- booking
/** "in 12 days" style countdown + urgency tone. */
function countdown(iso: string) {
  const n = daysBetween(tripToday(), iso);
  const w = t.explore.countdown;
  return { n, text: n === 0 ? w.today : n > 0 ? w.inDays(n) : w.daysAgo(-n) };
}

/**
 * "Needs booking" block: opens/book-by dates with countdowns, provider, price,
 * confirmation ref. Renders nothing when there is nothing to say.
 */
export function BookingNote({
  needsBooking,
  bookingOpens,
  bookBy,
  provider,
  price,
  confirmationRef,
  booked,
  compact,
}: {
  needsBooking?: "yes" | "no";
  bookingOpens?: string;
  bookBy?: string;
  provider?: string;
  price?: string;
  confirmationRef?: string;
  booked?: boolean;
  compact?: boolean;
}) {
  const money = useMoney();
  if (needsBooking !== "yes" && !confirmationRef) return null;
  const opens = bookingOpens ? countdown(bookingOpens) : null;
  const by = bookBy ? countdown(bookBy) : null;
  const opensFuture = !!opens && opens.n > 0;
  const urgent = !booked && !opensFuture && !!by && by.n <= 14;
  return (
    <div
      className={clsx("rounded-lg border px-3 py-2 text-meta leading-snug", booked ? "border-positive/30 bg-positive-soft" : "border-line-strong bg-sunken")}
      style={urgent ? { borderColor: "color-mix(in oklab, var(--caution) 55%, transparent)" } : undefined}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
          <CalendarClock size={14} aria-hidden /> {booked ? t.common.status.booked : t.explore.needsBooking}
        </span>
        {confirmationRef && <span className="font-mono text-xs text-positive">#{confirmationRef}</span>}
        {!booked && opensFuture && bookingOpens && (
          <span className="text-ink-2">
            {t.explore.opens(fmtDate(bookingOpens))} <span className="text-ink-3">({opens!.text})</span>
          </span>
        )}
        {!booked && !opensFuture && bookingOpens && <span className="text-positive">{t.explore.bookableNow}</span>}
        {!booked && bookBy && (
          <span className={urgent ? "font-semibold" : "text-ink-2"} style={urgent ? { color: "var(--warn-text)" } : undefined}>
            {t.explore.bookBy(fmtDate(bookBy))} <span className="text-ink-3">({by!.text})</span>
          </span>
        )}
      </div>
      {!compact && (provider || price) && (
        <div className="mt-1 text-ink-2">
          {provider && <span>{t.explore.via(provider)}</span>}
          {provider && price && " · "}
          {price && <span>{money.text(price)}</span>}
        </div>
      )}
    </div>
  );
}
