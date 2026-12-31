/** Shared transport helpers + the leg card used by /transport and the day page. */
import { useSwitch } from "@/lib/switches";
import { Disclosure } from "../Disclosure";
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import {
  ArrowRight,
  Bus,
  CarFront,
  Check,
  Plane,
  Ship,
  Train,
  TrainFront,
  TramFront,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { TransportLeg } from "@/shared/schema";
import { daysBetween, fmtDate } from "@/lib/dates";
import { bookingIdOf, expectedParty, isRealReport, stillToBook, ticketsFor } from "@/lib/booked";
import { useContent } from "@/lib/content";
import { isBooked, legName, legRoute } from "@/lib/items";
import { useMoney } from "@/lib/currency";
import { journeyLine } from "@/lib/journey-labels";
import { useJourneyTimes } from "@/lib/journey-zones";
import { usePeople } from "@/lib/people";
import { parseEstimate, useQuoteContext, type Estimate } from "@/lib/quotes";
import type { QuoteBasis } from "@/shared/api";
import { PriceBlock, PriceLine, QuoteMetric } from "../quotes/PriceBlock";
import { BookingReportDialog } from "../BookingReportDialog";
import { IconTile, type Tone } from "../IconTile";
import { RefChips } from "../bookings/TicketCards";
import { ClampText } from "../ClampText";
import { Journey } from "./Journey";
import { ItemState, itemState } from "../ItemState";
import { bookingState } from "@/lib/left-words";
import { t } from "@/i18n";
import { CJK_ALL_FROM_SYMBOLS, FULLWIDTH, cjk } from "@/lib/cjk";
import { namesOfTokens, rosterTokens } from "@/lib/roster";

export const LEG_ICON: Record<TransportLeg["kind"], LucideIcon> = {
  flight: Plane,
  hsr: TrainFront,
  train: Train,
  car: CarFront,
  transfer: CarFront,
  metro: TramFront,
  bus: Bus,
  boat: Ship,
};
/** "Flight", "High-speed rail"… in the current language. */
export const legLabel = (kind: TransportLeg["kind"]): string => t.transport.kinds[kind] ?? kind;
/** Leading-tile colour, matching the map lines (flights red, rail blue, water teal, roads sand). */
const LEG_TONE: Record<TransportLeg["kind"], Tone> = {
  flight: "red",
  hsr: "blue",
  train: "blue",
  car: "sand",
  transfer: "sand",
  metro: "sand",
  bus: "sand",
  boat: "teal",
};
export const LEG_COLOR: Record<TransportLeg["kind"], string> = {
  flight: "var(--accent)",
  hsr: "var(--rail)",
  train: "var(--rail)",
  car: "var(--tone-clay)",
  transfer: "var(--ink-3)",
  metro: "var(--ink-3)",
  bus: "var(--ink-3)",
  boat: "var(--positive)",
};

/** Where a local-script name starts: CJK symbols to ideographs, or full-width forms. */
const LOCAL_START = cjk([CJK_ALL_FROM_SYMBOLS, FULLWIDTH]);

/** "Harbour West 港西" -> { en: "Harbour West", zh: "港西" } */
export function splitLocal(s?: string): { en: string; zh?: string } {
  if (!s) return { en: "" };
  const i = s.search(LOCAL_START);
  if (i === -1) return { en: s.trim() };
  return {
    en: s
      .slice(0, i)
      .replace(/[\s(（]+$/, "")
      .trim(),
    zh: s
      .slice(i)
      .replace(/^[（(]|[)）]$/g, "")
      .trim(),
  };
}

export function travelersLabel(travelers: string): string {
  const s = travelers.trim();
  if (!s || s.toLowerCase() === "all") return t.transport.allTravelers;
  return t.transport.travelers(s.split(/\s*,\s*/));
}

export function onSaleInfo(
  leg: TransportLeg,
  today: string,
): { text: string; tone: "future" | "now" } | null {
  if (!leg.on_sale || isBooked(leg.status) || leg.status === "rejected")
    return null;
  const n = daysBetween(today, leg.on_sale);
  if (n > 0)
    return {
      text: t.transport.salesOpenIn(n, fmtDate(leg.on_sale)),
      tone: "future",
    };
  if (daysBetween(today, leg.date) >= 0)
    return { text: t.transport.onSaleSince(fmtDate(leg.on_sale)), tone: "now" };
  return null;
}

/** "Where" chips in "Add price" for a leg. */
const LEG_BASES: readonly QuoteBasis[] = ["per_person", "total"];
export const LEG_SOURCES = ["Airline direct", "Interislander / Bluebridge", "Rental company", "Other"];
const FARE_KINDS: TransportLeg["kind"][] = [
  "flight",
  "hsr",
  "train",
  "bus",
  "boat",
];

/**
 * Whether a leg takes price quotes: fares (flight, train, bus, boat) and
 * inter-city cars, plus anything with a quote already. Local metro and taxi
 * hops inside a city don't (their estimate still shows next to the times), nor
 * does a drive that is part of a car hire (the hire is what's priced).
 * Booked and rejected legs only keep the prices already entered.
 */
export function legPriced(leg: TransportLeg, quoteCount: number): boolean {
  if (quoteCount > 0) return true;
  if (leg.status === "rejected" || isBooked(leg.status) || leg.part_of) return false;
  return FARE_KINDS.includes(leg.kind) || leg.from_city !== leg.to_city;
}
/** Fares are per person (lib/quotes multiplies by the leg's travelers); a car is priced for the whole ride. */
export const legBasis = (leg: TransportLeg): QuoteBasis =>
  FARE_KINDS.includes(leg.kind) ? "per_person" : "total";
export const legEstimate = (leg: TransportLeg): Estimate | undefined =>
  parseEstimate(leg.price_local_pp, "per_person");

/**
 * One leg: route, places (English + 中文), times, on-sale countdown, notes (clamped), "I booked this" (a secondary
 * button: one action per item, the same name on every page, roadmap D.8). Its state is the shared status part: To book,
 * Alex is booking, Booked.
 *   <LegCard leg={leg} today={today} />
 * `showStatus` (default true) hides the badge where the context already says it; `bookable` overrides
 * whether "I booked this" shows (default: anything not booked or rejected). `price` picks the
 * price area in the body: "full" (PriceBlock, default) or "compact" (who/when + "Add price",
 * for alternatives); the latest quote (else the estimate) always shows next to the times.
 */
export function LegCard({
  leg,
  today,
  className,
  style,
  showStatus = true,
  bookable,
  price = "full",
}: {
  leg: TransportLeg;
  today: string;
  className?: string;
  style?: React.CSSProperties;
  showStatus?: boolean;
  bookable?: boolean;
  price?: "full" | "compact";
}) {
  const people = usePeople();
  const money = useMoney();
  const qc = useQuoteContext();
  const [open, setOpen] = useState(false);
  const clear = useSwitch("clear-pages");
  const Icon = LEG_ICON[leg.kind] ?? TrainFront;
  const from = splitLocal(leg.from_place);
  const to = splitLocal(leg.to_place);
  const sale = onSaleInfo(leg, today);
  // A drive in a hire car shows the hire's booking: it has none of its own.
  const bookingId = bookingIdOf(leg);
  const reports = people.bookingsFor(bookingId);
  const booked = isBooked(leg.status);
  const content = useContent().data;
  const everyone = rosterTokens();
  const parent = leg.part_of ? content?.transport.find((l) => l.id === leg.part_of) : undefined;
  // Booked one person at a time: who on this leg hasn't booked yet (empty until someone has).
  // Its people: a party a traveler saved on the booking (issue #76), else the leg's own.
  const forWhom = expectedParty(leg, everyone, people.state?.booking_parties?.find((p) => p.item_id === bookingId)?.traveler_ids);
  const missing = reports.some(isRealReport) ? stillToBook(forWhom, reports) : [];
  // Confirmation numbers live on the bookings in the app (D1): one per ticket, so everyone's shows.
  const tickets = ticketsFor(reports, forWhom, everyone);
  const journey = !!leg.segments;
  const canReport = !leg.part_of && (bookable ?? (!booked && leg.status !== "rejected"));
  // The status part, the same as Bookings and Prepare: a chosen leg says who is booking it (a flight: each their own).
  const owner = people.itemOwners.get(leg.id);
  const state =
    leg.status === "chosen" && !booked && !leg.part_of
      ? bookingState(leg.kind === "flight" ? { kind: "each" } : !owner?.owner && !owner?.owner_id ? { kind: "nobody" } : people.isMe(owner.owner_id, owner.owner) ? { kind: "me" } : { kind: "other", token: owner.owner_id ?? owner.owner ?? "" }, 0)
      : { state: itemState(leg.status, booked), words: undefined };
  const muted = leg.status === "rejected";
  const line = journeyLine(leg, useJourneyTimes()(leg));
  const times = line.times ?? "";
  const nextDay = line.mark;
  const dashed = leg.status === "shortlisted" || leg.status === "suggested";
  const estimate = legEstimate(leg);
  const hasMore = (!journey && !!(leg.from_place || leg.to_place)) || !!leg.notes || (!!parent && people.isTraveler);
  const hasQuote = !!people.latestQuote(leg.id);
  const priced = legPriced(leg, people.quotesFor(leg.id).length);
  const party = qc.party(leg.id);
  const priceProps = {
    targetId: leg.id,
    itemName: legName(leg),
    estimate,
    defaultBasis: legBasis(leg),
    sources: LEG_SOURCES,
    bases: LEG_BASES,
    context: [
      fmtDate(leg.date),
      times,
      leg.class,
      `${travelersLabel(leg.travelers)} (${t.transport.party(party)})`,
    ]
      .filter(Boolean)
      .join(" · "),
  };
  return (
    <article
      id={leg.id}
      style={style}
      className={clsx(
        "card scroll-mt-[calc(4.5rem+env(safe-area-inset-top))] p-4 lg:scroll-mt-6",
        muted && "is-dimmed",
        dashed && "border-dashed border-line-strong",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <IconTile icon={Icon} tone={LEG_TONE[leg.kind] ?? "sand"} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <h3 className="text-copy leading-snug font-semibold break-words text-ink">
              {/* the journey below lists the flight numbers */}
              {journey ? legRoute(leg) : legName(leg)}
            </h3>
            {showStatus && <ItemState state={state.state} words={state.words} />}
          </div>
          {clear ? (
            // The date is the heading it sits under, and "everyone" goes without saying: how, how long, and who only when not all of us.
            <p className="mt-0.5 text-meta text-ink-3">
              {[
                legLabel(leg.kind),
                muted && fmtDate(leg.date),
                !journey && times && `${times}${nextDay ?? ""}`,
                !journey && leg.duration,
                travelersLabel(leg.travelers) !== t.transport.allTravelers && travelersLabel(leg.travelers),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-ink-3">
              {legLabel(leg.kind)} · {fmtDate(leg.date)} · {travelersLabel(leg.travelers)}
            </p>
          )}
        </div>
      </div>

      {journey && <Journey leg={leg} className="mt-3" />}

      {!clear && !journey && (leg.from_place || leg.to_place) && (
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2 text-sm">
          <Place p={from} />
          <span className="pt-0.5 text-accent">→</span>
          <Place p={to} />
        </div>
      )}

      <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2 empty:hidden">
        {times && !journey && !clear && (
          <div>
            <dt className="sr-only">{t.transport.times}</dt>
            <dd className="font-medium tabular-nums text-ink">
              {times}
              {nextDay}
            </dd>
          </div>
        )}
        {leg.duration && (!clear || journey) && <Fact label={t.transport.duration} v={leg.duration} />}
        {leg.class && <Fact label={t.transport.class} v={leg.class} />}
        {hasQuote || estimate ? (
          <div>
            <dt className="sr-only">{t.transport.price}</dt>
            <dd>
              <QuoteMetric targetId={leg.id} estimate={estimate} />
            </dd>
          </div>
        ) : (
          leg.price_local_pp && (
            <Fact label={t.transport.price} v={t.transport.perPerson(String(money.text(leg.price_local_pp)))} />
          )
        )}
      </dl>

      {sale && (
        <p
          className={clsx(
            "mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
            sale.tone === "future"
              ? "bg-highlight-soft text-highlight"
              : "bg-positive-soft text-positive",
          )}
        >
          <TrainFront size={14} /> {sale.text}
        </p>
      )}
      {clear && hasMore && (
        <Disclosure title={t.transport.details} className="mt-1 -mb-2">
          <div className="grid gap-3 pb-2 text-sm text-ink-2">
            {!journey && (leg.from_place || leg.to_place) && (
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
                <Place p={from} />
                <span className="pt-0.5 text-ink-3" aria-hidden>→</span>
                <Place p={to} />
              </div>
            )}
            {leg.notes && <p className="leading-relaxed">{leg.notes}</p>}
            {parent && people.isTraveler && (
              <Link to={`/bookings?open=${encodeURIComponent(parent.id)}`} className="hit inline-flex items-center gap-1 justify-self-start font-medium text-ink underline decoration-line-strong underline-offset-2">
                {t.transport.partOf(legLabel(parent.kind).toLowerCase(), legRoute(parent))}
              </Link>
            )}
          </div>
        </Disclosure>
      )}
      {!clear && leg.notes && (
        <ClampText className="mt-3 text-xs leading-relaxed text-ink-3">
          {leg.notes}
        </ClampText>
      )}

      {/* The full price block only once someone has added a real price: before that the estimate is in the line above, and
          "Add price" is a quiet link, not a grey well on every leg (W-F21). */}
      {priced &&
        (price === "full" && hasQuote ? (
          <div className="mt-3">
            <PriceBlock {...priceProps} />
          </div>
        ) : (
          <PriceLine {...priceProps} className="mt-3" />
        ))}

      {tickets.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-medium text-ink-3">{t.transport.refs}</p>
          <RefChips tickets={tickets} />
        </div>
      )}

      {!clear && parent && people.isTraveler && (
        <Link to={`/bookings?open=${encodeURIComponent(parent.id)}`} className="hit mt-3 inline-flex items-center gap-1 text-meta font-medium text-ink-2 hover:underline">
          {t.transport.partOf(legLabel(parent.kind).toLowerCase(), legRoute(parent))} <ArrowRight size={14} aria-hidden />
        </Link>
      )}

      {(canReport || reports.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          {canReport && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setOpen(true)}
              disabled={people.readOnly || !people.online}
            >
              <Check size={14} aria-hidden /> {t.common.act.booked}
            </button>
          )}
          {reports.length > 0 && people.isTraveler && !parent && (
            <Link to={`/bookings?open=${encodeURIComponent(leg.id)}`} className="hit inline-flex items-center gap-1 text-meta font-medium text-positive hover:underline">
              {t.transport.bookingDetails} <ArrowRight size={14} aria-hidden />
            </Link>
          )}
          {missing.length > 0 && <span className="text-xs text-ink-3">{t.transport.stillToBook(namesOfTokens(missing))}</span>}
        </div>
      )}
      <BookingReportDialog
        open={open}
        onClose={() => setOpen(false)}
        targetId={leg.id}
        itemName={legName(leg)}
        defaultCost={
          leg.price_local_pp && /^\d+$/.test(leg.price_local_pp)
            ? Number(leg.price_local_pp)
            : undefined
        }
      />
    </article>
  );
}

function Place({ p }: { p: { en: string; zh?: string } }) {
  return (
    <span className="min-w-0">
      <span className="block break-words text-ink">{p.en || "—"}</span>
      {p.zh && <span lang={tripSettings().localScript?.lang} className="zh block text-meta text-ink-3">{p.zh}</span>}
    </span>
  );
}
function Fact({
  label,
  v,
  mono,
}: {
  label: string;
  v: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="sr-only">{label}</dt>
      <dd className={clsx(mono && "font-mono")}>{v}</dd>
    </div>
  );
}
