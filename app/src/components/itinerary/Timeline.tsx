/**
 * The Day page's timeline: one photo card per stop, the travel time between them, and a sheet with
 * the details when a card is tapped (photo, local-script name and address, directions, booking, swap).
 *
 *   <StopTimeline stops={views} date={d.date} city={d.city} onOpen={setOpenStop} selected={k} />
 *   <StopSheet views={views} index={openStop} onIndex={setOpenStop} date={d.date} today={today} />
 */
import { useToday } from "@/lib/clock";
import { useOnTheRoad } from "@/lib/on-the-road";
import { justWent } from "./just-went";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ArrowRight, CarFront, CarTaxiFront, Plane, TrainFront, TramFront, Check, ChevronLeft, ChevronRight, Clock, Footprints, Navigation, Route, SkipForward, Undo2 } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { AvatarStack } from "@/components/Avatar";
import { PlanLink } from "@/components/PlanLink";
import { Link } from "react-router";
import { BookingReportDialog } from "@/components/BookingReportDialog";
import { SuggestChangeButton } from "@/components/collab/SuggestChange";
import { CommentThread } from "@/components/CommentThread";
import { Dialog } from "@/components/Dialog";
import { ItemPosts } from "@/components/family/ItemPosts";
import { DirectionsSheet, hasDirections } from "@/components/DirectionsSheet";
import type { Tone } from "@/components/IconTile";
import { AddressLine } from "@/components/itemView";
import { Photo } from "@/components/Photo";
import { PlacePhoto } from "@/components/PlacePhoto";
import { SourceLine, type SourceFields } from "@/components/SourceLine";
import { LEG_ICON, LegCard } from "@/components/transport/legs";
import { endZone } from "@/lib/journey-labels";
import { useJourneyTimes } from "@/lib/journey-zones";
import { ClampText } from "@/components/ClampText";
import { ACTION_TILE, TILE_ICON } from "@/components/ui/tile";
import { Disclosure } from "@/components/Disclosure";
import { PhotoButton } from "@/components/journal/PhotoButton";
import { PaidButton } from "@/components/spend/PaidButton";
import { usePhase } from "@/lib/phase";
import { track } from "@/lib/track";
import { editableNow, keyDate } from "@/shared/stop-edits";
import { tripSettings } from "@/shared/trip-settings";
import { BookingRefs, ToPayNote } from "./StopEssentials";
import { bookingIdOf } from "@/lib/booked";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { fmtDate, fmtDay } from "@/lib/dates";
import type { TravelEstimate } from "@/lib/geo";
import { itemWantsPhoto, type Photo as PhotoInfo, takesOwnPhoto } from "@/lib/images";
import { groupNames } from "@/lib/now-next";
import { cityName, useCities, type IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import type { Day, TransportLeg } from "@/shared/schema";
import type { StopOutcomeState } from "@/shared/stops";
import { ownStopId, type PlannedStop } from "@/shared/stop-edits";
import { addedKindIcon, stopIcon } from "./helpers";
import { CJK_COMPAT, CJK_IDEOGRAPHS, CJK_SYMBOLS, cjk } from "@/lib/cjk";
import { BlockCard } from "./BlockCard";
import { type BlockInfo, timeRange } from "./blockView";
import { useDayInPlace } from "./DayInPlace";
import { useDidntGo, useInsteadOf, useUndoDidntGo } from "./instead";
import { EditedLine, PutBack, StopChangeMenu } from "./StopEdits";
import { useMarkStop } from "./went";

type Stop = Day["stops"][number];
/** Researched directions (text) or a map estimate. */
export type Leg = string | TravelEstimate;
/** `toPay`: what's still to pay on it, formatted ("€790"): expected, not spent (src/shared/to-pay.ts). */
export type StopBooking = { state: "booked"; toPay?: string } | { state: "open"; book_by?: string; booking_opens?: string; provider?: string };

/** One stop, with everything the card and the sheet need. */
export interface StopView {
  stop: Stop;
  ref?: IndexedItem;
  photo?: PhotoInfo;
  /** How to get here from the stop before: the day file's `travel` (shown between the cards), else a map estimate. */
  leg?: Leg;
  /** The drive or ride `leg` describes (the stop's `travel_ref`), while that text still holds: its booking, or its hire's. */
  drive?: TransportLeg;
  booking?: StopBooking;
  /** "Hillfield Movie Set" from "Hillfield Movie Set (bring passports)". */
  name: string;
  /** "bring passports": the bracketed part of the title, or the stop's notes. */
  note?: string;
  /** An optional stop (src/shared/stops.ts): its key, and Went (`done`) or Skipped once someone marked it. */
  detour?: { key: string; outcome?: StopOutcomeState };
  /** The stop's key (src/shared/stops.ts). */
  key?: string;
  /** Any stop, optional or not: Went (`done`) or Skipped once someone marked it in its sheet (D1 stop_outcomes). */
  outcome?: StopOutcomeState;
  /** Dragged to another place in the day (src/shared/stop-order.ts): its time is the slot's, an estimate. */
  moved?: boolean;
  /** What the group changed about it today or tomorrow (src/shared/stop-edits.ts): added, dropped, moved, new time. */
  plan?: PlannedStop<Stop>;
  /** A block (src/shared/blocks.ts): its places in walking order, and what else is near. */
  block?: BlockInfo;
  /** A place inside a block, shown in its own sheet: the block's key and the place's id. */
  member?: { blockKey: string; itemId: string };
}

/** Dropped, or moved to the other day: shown struck through with who did it, and not counted. */
export const isGhost = (v?: StopView) => !!(v?.plan?.dropped || v?.plan?.movedOut);

/** The stop's time; "~18:00" once it was moved, since it took the time of the place it moved into. */
function StopTime({ v }: { v: StopView }) {
  if (!v.stop.time) return null;
  const range = timeRange(v.stop);
  // A journey's departure says which time zone it is in (the airport's, not the reader's).
  const zone = v.ref?.kind === "transport" && !v.stop.end ? <DepartureZone leg={v.ref.item as TransportLeg} time={v.stop.time} /> : null;
  if (!v.moved)
    return (
      <>
        {range}
        {zone}
      </>
    );
  return (
    <>
      <span title={t.itinerary.day.reorder.approxTime(v.stop.time)}>
        <span aria-hidden>~</span>
        <span className="sr-only">{t.itinerary.day.reorder.approxTime(v.stop.time)}</span>
        <span aria-hidden>{range}</span>
      </span>
      {zone}
    </>
  );
}

/** The zone of a journey's take-off beside the stop's time, only when that time is the take-off's: nothing is guessed. */
function DepartureZone({ leg, time }: { leg: TransportLeg; time: string }) {
  const first = useJourneyTimes()(leg)?.flights[0]?.from;
  const zone = first?.time === time ? endZone(first) : undefined;
  if (!zone) return null;
  return (
    <span className="ml-1 font-medium text-ink-3" title={zone.title}>
      {zone.short}
      <span className="sr-only"> ({zone.title})</span>
    </span>
  );
}

/** Which line a stop sits on: the day's own (0), or a detour off it (1) until someone marks it Went. */
const laneOf = (v?: StopView): 0 | 1 => (v?.detour && v.detour.outcome !== "done" ? 1 : 0);

const KIND_TONE: Record<NonNullable<Stop["kind"]>, Tone> = {
  sight: "teal",
  meal: "clay",
  transport: "blue",
  hotel: "gold",
  shopping: "plum",
  show: "red",
  activity: "teal",
  free: "sand",
};
export const stopTone = (k?: Stop["kind"]): Tone => (k && KIND_TONE[k]) || "sand";

/** The stop's icon: a travel stop shows how we travel (plane, train, metro, car) from its leg or place; else its kind. */
export function iconFor(v: StopView) {
  const it = v.ref?.item as { kind?: string } | undefined;
  if (v.ref?.kind === "transport" && it?.kind) return LEG_ICON[it.kind as TransportLeg["kind"]] ?? stopIcon(v.stop.kind);
  if (v.ref?.kind === "place" && it?.kind === "airport") return Plane;
  if (v.ref?.kind === "place" && it?.kind === "station") return TrainFront;
  return v.stop.kind === "free" && ownStopId(v.key) ? addedKindIcon("free") : stopIcon(v.stop.kind);
}

/**
 * Splits a stop title into the name and its bracketed note, dropping any local-script text (the sheet shows it big).
 *   "Dinner: Kai Whaka (seafood platter)" → { name: "Dinner: Kai Whaka", note: "seafood platter" }
 */
export function splitStopTitle(title: string): { name: string; note?: string } {
  const m = title.match(/^(.*?)\s*[(（]([^()（）]*)[)）]\s*$/);
  const head = m ? m[1] : title;
  // The card's chip says whether it's booked (from real bookings), so the title's own "booked" would say it twice.
  const note = m?.[2].trim().replace(/^booked\b[,;:\s]*/i, "").replace(/\s+booked$/i, "");
  const name = head.replace(cjk([CJK_SYMBOLS, CJK_IDEOGRAPHS, CJK_COMPAT], "+", "g"), " ").replace(/(^|\s)[\u00b7\u30fb](?=\s|[:,.]|$)/g, "$1").replace(/\s+/g, " ").replace(/\s+([:,.])/g, "$1").trim();
  return { name: name || head.trim(), note: note || undefined };
}

export interface LegSummary {
  mode?: "walk" | "metro" | "car";
  /** "20 min", "45–60 min", "1h15–1h30". */
  duration?: string;
}

const LEG_MODE = /\b(on foot|walk(?:ing)?)\b|\b(bus|train|tram|ferry|shuttle)\b|\b(uber|taxi|driver|drive|driving|rental car|hotel car)\b/gi;
const LEG_TIME = /(\d+h\d*|\d+)(?:\s*[-–]\s*(\d+h\d*|\d+))?\s*(min\b|hours?\b)?(\s+walk)?/gi;

/**
 * The researched directions boiled down to the line between two cards; the sheet keeps the whole text.
 * Reads the first sentence only (the rest is usually a backup or the way home).
 *   "Shuttle bus straight to the visitor centre, no change: ~20 min, ~$3. The east gate…" → { mode: "metro", duration: "20 min" } ("metro" = public transport)
 */
export function summarizeLeg(text: string): LegSummary {
  const first = text.split(/[.;]\s+(?=[A-Z])/)[0];
  const found = [...first.matchAll(LEG_MODE)];
  // A walk to the station doesn't make it a walking leg.
  const hit = found.find((m) => m[2]) && !found[0][3] ? found.find((m) => m[2]) : found[0];
  const mode = !hit ? undefined : hit[1] ? "walk" : hit[2] ? "metro" : "car";
  for (const m of first.matchAll(LEG_TIME)) {
    const hours = /h/.test(m[1]);
    if (!m[3] && !hours) continue;
    if ((m[4] || /walk\s*~?$/i.test(first.slice(0, m.index))) && mode !== "walk") continue;
    return { mode, duration: `${m[1]}${m[2] ? `–${m[2]}` : ""}${hours ? "" : " min"}` };
  }
  return { mode };
}

// ---------------------------------------------------------------- timeline

/**
 * `actions` (the Day page's Edit mode): what goes under each card, e.g. <StopEditActions />. Dropped and moved-away
 * stops stay in place struck through and take no number, so the numbers still match the map.
 */
export function StopTimeline({
  stops,
  selected,
  onOpen,
  actions,
  marks,
  quickMark = false,
  onOpenPlace,
}: {
  stops: StopView[];
  selected?: number | null;
  onOpen: (k: number) => void;
  /** A place inside the block at `k` was tapped (its `i`th row): open that place's sheet. */
  onOpenPlace?: (k: number, i: number) => void;
  actions?: (v: StopView, k: number) => ReactNode;
  /** Today: the keys of the stop happening now and the one after (lib/now-next.ts). */
  marks?: { now?: string; next?: string };
  /** A Went check (and Skip in a small menu) on each card: today and past trip days, travelers only. */
  quickMark?: boolean;
}) {
  const inPlace = useDayInPlace();
  const markOf = (v: StopView): StopMark | undefined => (!v.key ? undefined : v.key === marks?.now ? "now" : v.key === marks?.next ? "next" : undefined);
  const numbers: (number | undefined)[] = [];
  let count = 0;
  for (const v of stops) numbers.push(isGhost(v) ? undefined : ++count);
  // The day's line runs past a detour when there's a stop of its own on both sides (within the same section).
  const row = (v: StopView, k: number, first: boolean, run: StopView[], i: number) => {
    const lane = laneOf(v);
    const from = first ? lane : laneOf(run[i - 1]);
    const mainBefore = run.slice(0, i).some((x) => laneOf(x) === 0);
    const mainAfter = run.slice(i + 1).some((x) => laneOf(x) === 0);
    // In the gap above: the day's line carries on straight when it has somewhere to go on both ends.
    const rail = from === 0 && lane === 0 ? true : from === 0 ? mainAfter : lane === 0 ? mainBefore : mainBefore && mainAfter;
    return (
      <li key={k} data-stop-key={v.key}>
        {/* The way here sits between the cards; before the first one only when the day file says how (from the hotel). */}
        {(!first || typeof v.leg === "string") && <TravelGap leg={v.leg} drive={v.drive} onOpen={() => onOpen(k)} from={from} to={lane} rail={rail} top={first} />}
        {v.block && !isGhost(v) ? (
          <BlockCard view={v} n={numbers[k]} selected={selected === k} onOpen={() => onOpen(k)} onOpenPlace={(i) => onOpenPlace?.(k, i)} mark={markOf(v)} canTick={quickMark} />
        ) : lane === 1 ? (
          <Detour view={v} n={numbers[k]} selected={selected === k} onOpen={() => onOpen(k)} through={mainBefore && mainAfter} lastInRun={i === run.length - 1} mark={markOf(v)} onDay={quickMark} />
        ) : (
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <StopCard view={v} n={numbers[k]} selected={selected === k} onOpen={() => onOpen(k)} tone={isGhost(v) || v.outcome === "skipped" ? "skipped" : undefined} mark={markOf(v)} />
            </div>
            {!isGhost(v) && (inPlace && v.outcome === "skipped" ? <UndoDidntGo view={v} /> : quickMark && <QuickMark view={v} />)}
          </div>
        )}
        {actions && <RowActions>{actions(v, k)}</RowActions>}
      </li>
    );
  };

  // Runs of stops with the same group (who it's for) become one section. Numbers carry on across sections, to match the map.
  const runs: { group?: string; stops: { v: StopView; k: number }[] }[] = [];
  stops.forEach((v, k) => {
    const last = runs.at(-1);
    if (last && last.group === v.stop.group) last.stops.push({ v, k });
    else runs.push({ group: v.stop.group, stops: [{ v, k }] });
  });
  if (!runs.some((r) => r.group)) return <ol className="relative">{stops.map((v, k) => row(v, k, k === 0, stops, k))}</ol>;

  return (
    <div className="space-y-8">
      {runs.map((r) =>
        r.group ? (
          <GroupSection key={r.stops[0].k} group={r.group} stops={r.stops.map((x) => x.v)}>
            {r.stops.map(({ v, k }, i) => row(v, k, i === 0, r.stops.map((x) => x.v), i))}
          </GroupSection>
        ) : (
          <ol key={r.stops[0].k} className="relative">
            {r.stops.map(({ v, k }, i) => row(v, k, i === 0, r.stops.map((x) => x.v), i))}
          </ol>
        ),
      )}
    </div>
  );
}

/** What goes under a card (Edit day's "Change…", a dropped stop's "Put back"); nothing at all when there's nothing. */
function RowActions({ children }: { children: ReactNode }) {
  if (children == null || children === false) return null;
  return <div className="pt-1.5 pl-12">{children}</div>;
}

/** One traveler's (or pair's) part of a day when the group is apart, headed like a city on the itinerary list: who, then where they're going. */
function GroupSection({ group, stops, children }: { group: string; stops: StopView[]; children: ReactNode }) {
  const cities = useCities();
  const names = group.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
  const legs = stops.flatMap((v) => (v.ref?.kind === "transport" ? [v.ref.item as TransportLeg] : []));
  const place = (slug: string) => {
    const en = cityName(cities, slug).en;
    return en.charAt(0).toUpperCase() + en.slice(1);
  };
  const route = legs.length > 0 && legs[0].from_city !== legs.at(-1)!.to_city ? `${place(legs[0].from_city)} → ${place(legs.at(-1)!.to_city)}` : undefined;
  return (
    <section aria-label={t.common.list(names)}>
      <div className="mb-3 flex items-center gap-2.5 border-b border-line pb-2">
        <AvatarStack names={names} size={24} />
        <h3 className="font-display text-xl font-medium text-ink">{t.common.list(names)}</h3>
        {route && <span className="ml-auto shrink-0 text-xs text-ink-3">{route}</span>}
      </div>
      <ol className="relative">{children}</ol>
    </section>
  );
}

/** The two lines' x positions in the gap's drawing: the day's line under the numbers, and the detour's under an indented number. */
const MAIN_X = 22.5;
const DETOUR_X = 58.75;

/**
 * How we get between two cards, on the timeline's rail. The day file's directions (`travel`: a drive, a ride, "fuel in
 * Fairview if needed") read in full as a light note, never a card or a number; a map estimate stays a few words. Tapping
 * it opens the stop, where the directions are again with the booking. Next to a detour the rail bends: a dashed curve
 * swings out to the detour's number and back, while the day's own line runs straight past (`rail`) when it has a stop
 * to reach. `top`: before the day's first card (the way from the hotel), with no line above it.
 */
function TravelGap({ leg, drive, onOpen, from = 0, to = 0, rail = true, top = false }: { leg?: Leg; drive?: TransportLeg; onOpen: () => void; from?: 0 | 1; to?: 0 | 1; rail?: boolean; top?: boolean }) {
  if (from === 0 && to === 0)
    return (
      <div className="flex min-h-5 items-stretch gap-3 pl-5.5">
        <span className={clsx("min-h-5 w-px shrink-0 self-stretch", top ? "bg-gradient-to-b from-transparent to-line-strong" : "bg-line-strong")} aria-hidden />
        {typeof leg === "string" ? <TravelNote text={leg} drive={drive} onOpen={onOpen} /> : leg && <GapLabel leg={leg} onOpen={onOpen} />}
      </div>
    );
  const x0 = from ? DETOUR_X : MAIN_X;
  const x1 = to ? DETOUR_X : MAIN_X;
  return (
    <div className="relative flex min-h-9 items-center py-1.5 pl-19">
      <svg className="pointer-events-none absolute inset-y-0 left-0 h-full w-20 overflow-visible" viewBox="0 0 80 100" preserveAspectRatio="none" aria-hidden>
        {rail && <path d={`M${MAIN_X} 0V100`} className="stroke-line-strong" fill="none" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
        <path
          d={x0 === x1 ? `M${x0} 0V100` : `M${x0} 0C${x0} 60 ${x1} 40 ${x1} 100`}
          className="stroke-accent/55"
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {typeof leg === "string" ? <TravelNote text={leg} drive={drive} onOpen={onOpen} /> : leg && <GapLabel leg={leg} onOpen={onOpen} />}
    </div>
  );
}

/** The mode a note's words name anywhere in it ("Leave at 09:00. … drive …" is a drive), for its icon. */
function noteMode(text: string): LegSummary["mode"] {
  const first = summarizeLeg(text).mode;
  if (first) return first;
  const m = [...text.matchAll(LEG_MODE)][0];
  return !m ? undefined : m[1] ? "walk" : m[2] ? "metro" : "car";
}

/**
 * The day file's way to the next stop, in full and lighter than a card: an instruction between two numbered stops,
 * not a stop. A drive in the hire car shows the hire's booking reference under it (the booking is on the hire).
 */
function TravelNote({ text, drive, onOpen }: { text: string; drive?: TransportLeg; onOpen: () => void }) {
  const mode = drive?.kind === "car" ? "car" : noteMode(text);
  const Icon = mode === "walk" ? Footprints : mode === "metro" ? TramFront : mode === "car" ? CarFront : Route;
  return (
    <div className="min-w-0 flex-1" data-travel-note>
      {/* The note itself is the tap target, at least 44 px tall (S-F31, T8). */}
      <button type="button" onClick={onOpen} aria-label={`${t.itinerary.day.getThere}: ${text}`} className="press flex min-h-11 max-w-prose items-center gap-2 rounded py-1 text-left text-meta leading-snug text-ink-2 hover:text-ink">
        <Icon size={14} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      </button>
      {drive && <DriveBooking leg={drive} />}
    </div>
  );
}

/** "Hire car booked · ABC123" under a drive in the hire car (its booking is the hire's), or a booked ride's own reference. Travelers only. */
function DriveBooking({ leg }: { leg: TransportLeg }) {
  const people = usePeople();
  const id = bookingIdOf(leg);
  const refs = people.bookingsFor(id).filter((b) => b.confirmation_ref && (b.status ?? "active") === "active");
  if (!people.isTraveler || !refs.length) return null;
  const words = refs.map((b) => b.confirmation_ref!).join(", ");
  const label = leg.part_of ? t.itinerary.day.travelNote.hireBooked(words) : t.itinerary.day.travelNote.rideBooked(words);
  return (
    <Link
      to={`/bookings?open=${encodeURIComponent(id)}`}
      aria-label={t.itinerary.day.travelNote.openBooking(label)}
      className="hit mt-0.5 ml-5.5 inline-flex items-center gap-1 py-0.5 text-xs font-medium text-positive underline decoration-positive/30 underline-offset-2"
    >
      <Check size={12} aria-hidden /> <span className="tabular-nums">{label}</span>
    </Link>
  );
}

function GapLabel({ leg, onOpen }: { leg: Leg; onOpen: () => void }) {
  const short = typeof leg === "string" ? summarizeLeg(leg) : { mode: leg.mode === "walk" ? ("walk" as const) : ("car" as const), duration: `${leg.minutes} min` };
  const Icon = short.mode === "walk" ? Footprints : short.mode === "metro" ? TramFront : short.mode === "car" ? CarTaxiFront : Route;
  const label = short.mode ? t.itinerary.day.gapModes[short.mode] : t.itinerary.day.directions;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={typeof leg === "string" ? `${t.itinerary.day.getThere}: ${leg}` : undefined}
      className="press flex min-h-11 items-center gap-1.5 rounded py-1 text-xs text-ink-2 hover:text-ink"
    >
      <Icon size={14} className="shrink-0 text-ink-3" aria-hidden />
      {label}
      {short.duration && <span className="tabular-nums">· {short.duration}</span>}
    </button>
  );
}

export function LegLine({ leg, className }: { leg: Leg; className?: string }) {
  if (typeof leg === "string")
    return (
      <p className={clsx("flex min-w-0 items-start gap-1.5", className ?? "text-xs text-ink-3")}>
        <Route size={14} className="mt-1 shrink-0" aria-hidden /> <span className="min-w-0">{leg}</span>
      </p>
    );
  const km = leg.km < 10 ? leg.km.toFixed(1) : String(Math.round(leg.km));
  return (
    <p className={clsx("flex items-center gap-1.5", className ?? "text-xs text-ink-3")} title={t.itinerary.day.estimated}>
      {leg.mode === "walk" ? <Footprints size={14} className="shrink-0" aria-hidden /> : <CarTaxiFront size={14} className="shrink-0" aria-hidden />}
      {leg.mode === "walk" ? t.itinerary.day.walk(leg.minutes) : t.itinerary.day.taxi(leg.minutes)} · {km} km
    </p>
  );
}

/** `road`: the trip has started, so a stop still to book says that and no more (lib/on-the-road.ts); one that is over says nothing. */
function BookingChip({ booking, road, over }: { booking: StopBooking; road?: boolean; over?: boolean }) {
  const today = useToday();
  if (road && over && booking.state !== "booked") return null;
  if (booking.state === "booked")
    return (
      <>
        <span className="inline-flex items-center gap-1 rounded-full bg-positive-soft px-2 py-0.5 text-xs font-semibold text-positive">
          <Check size={12} aria-hidden /> {t.itinerary.day.booked}
        </span>
        {booking.toPay && <span className="rounded-full bg-highlight-soft px-2 py-0.5 text-xs font-semibold tabular-nums text-highlight">{t.money.toPay.dayChip(booking.toPay)}</span>}
      </>
    );
  // On the trip, a day booking opens is worth saying only while it is ahead.
  const opens = booking.booking_opens && !(road && booking.booking_opens <= today) ? booking.booking_opens : undefined;
  const label = opens ? t.itinerary.day.opensShort(fmtDate(opens)) : road ? t.itinerary.day.notBooked : booking.book_by ? t.itinerary.day.bookByShort(fmtDate(booking.book_by)) : t.itinerary.day.toBook;
  return <span className="rounded-full bg-highlight-soft px-2 py-0.5 text-xs font-semibold text-highlight">{label}</span>;
}

const NOTE_ON_CARD = 60;

/** The stamp on a stop people went to (switch `clear-pages`). It lands when it is this tap that marked it, and is simply there otherwise. */
function WentStamp({ view: v }: { view: StopView }) {
  const [lands] = useState(() => justWent(v.detour?.key ?? v.key));
  return (
    <span data-went-stamp={lands ? "lands" : ""} className={clsx("went-stamp", lands && "went-stamp-lands")}>
      {t.itinerary.day.detour.went}
    </span>
  );
}

/** Went, on any stop: an optional stop keeps its mark on `detour` (DayPage), and once marked Went it is drawn on the day's line like the rest. */
const wentTo = (v: StopView) => (v.detour?.outcome ?? v.outcome) === "done";

/** Nothing left to book for it: they went, or its day has gone. */
const isOver = (v: StopView, today: string) => (wentTo(v) && !isGhost(v)) || (!!v.key && keyDate(v.key) < today);

/**
 * One stop. With a photo: a tall card with the thumbnail. Without one (lunch "near Wangfujing", a store
 * we have no good picture of): a compact row with the kind's icon, so a missing photo never leaves a big
 * empty square. The whole card is the button; its text (time, kind, name, booking, note) is its label.
 */
function StopCard({ view: v, n, selected, onOpen, tone, mark }: { view: StopView; n?: number; selected: boolean; onOpen: () => void; tone?: "detour" | "skipped"; mark?: StopMark }) {
  const inPlace = useDayInPlace();
  const clear = useSwitch("clear-pages");
  const road = useOnTheRoad();
  const today = useToday();
  const ghost = isGhost(v);
  const Icon = iconFor(v);
  const skipped = tone === "skipped";
  // Went: the good news, so the card keeps its colour and gets a stamp; only "Didn't go" fades. (Without the switch, the card steps back.)
  const went = wentTo(v) && !ghost;
  const done = went && !clear;
  const stamped = went && clear && !skipped;
  const over = isOver(v, today);
  // A logo sits in the small tile, like an icon.
  const compact = !v.photo || v.photo.kind === "logo" || skipped;
  // A long note is for the sheet; on the card it would only be cut off.
  const note = v.note && v.note.length <= NOTE_ON_CARD ? v.note : undefined;
  return (
    // Narrow for its text size (under 17rem: a phone with large text, roadmap D.18): the picture and the chevron on a row, the words
    // under them at the card's full width.
    <button type="button" onClick={onOpen} aria-haspopup="dialog" className="press group @container flex w-full items-center gap-1 text-left">
      {/* number on the rail (matches the map pins) */}
      <span className="flex w-11 shrink-0 justify-center">
        <span
          className={clsx(
            "relative grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums",
            !tone && "bg-accent text-on-accent",
            tone === "detour" && "border-[1.5px] border-dashed border-accent bg-paper text-accent",
            skipped && "border border-dashed border-line-strong bg-paper text-ink-3",
            mark === "now" && "ring-2 ring-accent/30 ring-offset-2 ring-offset-paper",
          )}
          aria-hidden
        >
          {n ?? ""}
        </span>
      </span>
      <span
        className={clsx(
          "card flex min-w-0 flex-1 items-center gap-3 pr-3 transition-[border-color,box-shadow,opacity] @max-[17rem]:flex-wrap duration-(--motion-fast) group-hover:border-line-strong",
          compact ? "px-2.5 py-2" : "p-2.5",
          tone === "detour" && "border-dashed border-accent/40",
          skipped && "border-dashed bg-transparent shadow-none",
          done && "bg-transparent shadow-none",
          selected && "border-accent/60 shadow-float",
        )}
      >
        {/* In px, like an icon: with large text the words grow and the picture keeps its size (roadmap D.18). */}
        {!skipped && (
          <span className="relative shrink-0">
            <Photo photo={v.photo} icon={Icon} tone={stopTone(v.stop.kind)} className={clsx(compact ? "size-[40px] rounded-lg" : tone ? "size-[56px] rounded-xl sm:size-[64px]" : "size-[64px] rounded-xl sm:size-[80px]", done && "opacity-60")} />
            {stamped && <WentStamp view={v} />}
          </span>
        )}
        <span className={clsx("min-w-0 flex-1", !skipped && "@max-[17rem]:order-last @max-[17rem]:basis-full")}>
          {v.detour && <span className="sr-only">{t.itinerary.day.detour.label}: </span>}
          {(v.stop.time || mark || done) && (
            <span className="block text-meta font-semibold tabular-nums text-ink-2">
              {mark && (
                <span className="mr-1.5 inline-flex items-center gap-1 font-bold text-accent">
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden />
                  {t.itinerary.day.marks[mark]}
                  {v.stop.time && <span aria-hidden> ·</span>}
                </span>
              )}
              <StopTime v={v} />
              {v.moved && <span className="ml-1.5 font-normal text-ink-3">· {t.itinerary.day.reorder.moved}</span>}
              {done && (
                <span className={clsx("inline-flex items-center gap-0.5 font-semibold text-positive", v.stop.time && "ml-1.5")}>
                  {v.stop.time && "· "}
                  <Check size={12} strokeWidth={2.5} aria-hidden /> {t.itinerary.day.detour.went}
                </span>
              )}
            </span>
          )}
          <span className={clsx("mt-0.5 line-clamp-2 block text-copy leading-snug @max-[17rem]:line-clamp-none", mark ? "font-bold" : "font-semibold", skipped ? "text-ink-2 line-through decoration-ink-3/60" : done ? "text-ink-2" : "text-ink")}>{v.name}</span>
          {ghost ? (
            <EditedLine view={v} className="mt-0.5" />
          ) : skipped ? (
            <span className="mt-0.5 block text-xs text-ink-3">{inPlace ? <DidntGoWords view={v} /> : t.itinerary.day.detour.skipped}</span>
          ) : (
            (note || (v.booking && !(road && over && v.booking.state !== "booked"))) && (
              <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                {v.booking && <BookingChip booking={v.booking} road={road} over={over} />}
                {note && <span className="min-w-0 text-xs text-ink-2">{note}</span>}
              </span>
            )
          )}
          {!ghost && <EditedLine view={v} className="mt-0.5" />}
        </span>
        <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5 @max-[17rem]:ml-auto" aria-hidden />
      </span>
    </button>
  );
}

/**
 * An optional stop nobody has marked Went: indented off the day's line, on a dashed branch that curves out of the stop
 * before and back into the stop after (TravelGap draws the curves; this draws the branch through the row). The day's own
 * line carries on straight past it (`through`). Under the card, from the stop's own day onward (`onDay`, the same rule as
 * the regular stops' quick marks): Went (it joins the day, and family can see it) and Skip (it stays on the branch,
 * faded); a skipped one offers Undo instead. Before its day the stop offers nothing (roadmap D.8, S-F17): changing the
 * plan goes through Edit plan or a proposal.
 */
function Detour({ view: v, n, selected, onOpen, through, lastInRun, mark, onDay }: { view: StopView; n?: number; selected: boolean; onOpen: () => void; through: boolean; lastInRun: boolean; mark?: StopMark; /** the day has come (date <= today), and the day is not being edited */ onDay: boolean }) {
  const people = usePeople();
  const skipped = v.detour?.outcome === "skipped";
  const canMark = (onDay || skipped) && people.isTraveler && !people.readOnly && !!v.detour;
  return (
    <div className="relative pl-9">
      {through && <span className="absolute inset-y-0 left-5.5 w-px bg-line-strong" aria-hidden />}
      <div className="relative">
        <span className={clsx("absolute left-5.5 border-l-[1.5px] border-dashed border-accent/55", lastInRun && !canMark ? "top-0 h-1/2" : "inset-y-0")} aria-hidden />
        <StopCard view={v} n={n} selected={selected} onOpen={onOpen} tone={skipped ? "skipped" : "detour"} mark={mark} />
      </div>
      {canMark && (
        <div className="relative flex flex-wrap items-center gap-1.5 pt-1.5 pl-11">
          {!lastInRun && <span className="absolute inset-y-0 left-5.5 border-l-[1.5px] border-dashed border-accent/55" aria-hidden />}
          <DetourActions view={v} />
        </div>
      )}
    </div>
  );
}

/** Went / Skip on a stop (on a detour's card, or in any stop's sheet), Undo once marked. The whole group shares the answer (D1 stop_outcomes). */
function DetourActions({ view: v, size = "sm" }: { view: StopView; size?: "sm" | "md" }) {
  const people = usePeople();
  const d = t.itinerary.day.detour;
  const mark = useMarkStop();
  const inPlace = useDayInPlace();
  const key = v.detour?.key ?? v.key;
  const [didntGo, question] = useDidntGo(key ? keyDate(key) : "");
  const undoDidntGo = useUndoDidntGo();
  const outcome = v.detour?.outcome ?? v.outcome;
  if (!key || !people.isTraveler) return null;
  // Queued on the phone (works offline); the toast's Undo puts back what was there.
  const set = (o: StopOutcomeState | null) => mark({ key, date: keyDate(key), time: v.stop.time }, o);
  const pill = clsx("hit press inline-flex items-center gap-1.5 rounded-full border font-semibold transition-colors duration-(--motion-fast)", size === "sm" ? "min-h-8 px-3 text-xs" : "min-h-10 px-4 text-sm");
  if (outcome)
    return (
      <button type="button" onClick={() => (inPlace && outcome === "skipped" ? undoDidntGo(key) : set(null))} aria-label={d.undoFor(v.name)} className={clsx(pill, "border-line bg-card text-ink-2 hover:text-ink")}>
        <Undo2 size={size === "sm" ? 13 : 15} aria-hidden /> {t.common.undo}
      </button>
    );
  return (
    <>
      {question}
      <button type="button" onClick={() => set("done")} aria-label={d.wentTo(v.name)} className={clsx(pill, "border-transparent bg-positive-soft text-positive hover:border-positive/40")}>
        <Check size={size === "sm" ? 13 : 15} strokeWidth={2.5} aria-hidden /> {d.went}
      </button>
      <button type="button" onClick={() => didntGo(v)} aria-label={inPlace ? t.itinerary.inPlace.didntGoTo(v.name) : d.skipName(v.name)} className={clsx(pill, "border-line bg-card text-ink-2 hover:border-line-strong hover:text-ink")}>
        <SkipForward size={size === "sm" ? 13 : 15} aria-hidden /> {inPlace ? t.itinerary.inPlace.didntGo : d.skip}
      </button>
    </>
  );
}

/** "Didn't go", and where people went instead when they said so. */
export function DidntGoWords({ view: v }: { view: StopView }) {
  const other = useInsteadOf()(v.detour?.key ?? v.key);
  return other ? t.itinerary.inPlace.didntGoWent(other.name) : t.itinerary.inPlace.didntGo;
}

/** Undo beside a stop marked Didn't go, where its Went check was: it stays there, so the mark can be taken back at any time. */
function UndoDidntGo({ view: v }: { view: StopView }) {
  const people = usePeople();
  const undo = useUndoDidntGo();
  if (!v.key || !people.isTraveler || people.readOnly) return null;
  return (
    <button type="button" onClick={() => undo(v.key!)} aria-label={t.itinerary.day.detour.undoFor(v.name)} className="btn btn-ghost btn-sm min-h-11 shrink-0">
      <Undo2 size={14} aria-hidden /> {t.common.undo}
    </button>
  );
}

type StopMark = "now" | "next";

/**
 * Went in one tap on a stop's card (post-trip A2); tapping the check again takes it back. Skip lives in the stop's
 * "Change…" menu (its sheet, or Edit day). Through the write queue, so it works offline and the toast offers Undo;
 * Went on a stop of today also tells family we're there (./went.ts).
 */
function QuickMark({ view: v }: { view: StopView }) {
  const people = usePeople();
  const mark = useMarkStop();
  const d = t.itinerary.day.detour;
  const key = v.key;
  if (!key || !people.isTraveler || people.readOnly) return null;
  const went = wentTo(v);
  return (
    <button
      type="button"
      aria-pressed={went}
      aria-label={went ? t.itinerary.day.undoWent(v.name) : d.wentTo(v.name)}
      title={d.went}
      onClick={() => mark({ key, date: keyDate(key), time: v.stop.time }, went ? null : "done")}
      className="press group/went grid size-11 shrink-0 place-items-center rounded-full"
    >
      <span
        className={clsx(
          "grid size-8 place-items-center rounded-full border-2 transition-colors duration-(--motion-fast)",
          went ? "border-positive bg-positive text-on-accent" : "border-line-strong bg-card text-ink-3 group-hover/went:border-positive group-hover/went:text-positive",
        )}
      >
        <Check size={16} strokeWidth={2.5} aria-hidden />
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- sheet

/**
 * The stop's details: a bottom sheet on phones, a side panel on laptops. ‹ › (and ← →) step through the day.
 * On the road: local-script name and address → time → four tiles (Directions, Went, Paid, Photo) → Change… → ticket and
 * booking → getting here and notes → posts → comments (travelers only, folded) → About this place (folded).
 * Planning: photo → time and kind → Went / Skip → actions → the note and what the item is → local script → journal → comments.
 */
export function StopSheet({
  views,
  index,
  onIndex,
  date,
  city,
  today,
}: {
  views: StopView[];
  index: number | null;
  onIndex: (k: number | null) => void;
  date: string;
  city?: string;
  today: string;
}) {
  const people = usePeople();
  const inPlace = useDayInPlace();
  const road = useOnTheRoad();
  const phase = usePhase();
  // On the road (H3): the trip layout; planning keeps decide, discuss, price first.
  const trip = phase.mode === "trip" || editableNow(date, today, "near");
  const [directions, setDirections] = useState(false);
  const [booking, setBooking] = useState(false);
  // The photo's own dialog (PlacePhoto) is on top: the arrows are its, not the stop sheet's.
  const [photoOpen, setPhotoOpen] = useState(false);
  const mark = useMarkStop();
  const open = index != null && !!views[index];
  // Keep the last stop while the sheet slides away.
  const [shown, setShown] = useState(index ?? 0);
  useEffect(() => {
    if (index != null) setShown(index);
  }, [index]);
  const k = index ?? shown;
  const v = views[k];

  // ← / → step through the stops (not while typing or while another dialog is on top).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || directions || booking || photoOpen) return;
      if ((e.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (e.key === "ArrowLeft" && k > 0) onIndex(k - 1);
      else if (e.key === "ArrowRight" && k < views.length - 1) onIndex(k + 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, k, views.length, onIndex, directions, booking, photoOpen]);

  if (!v) return null;
  const ref = v.ref;
  const item = ref?.item as (IndexedItem["item"] & { address_local?: string; notes?: string; summary?: string }) | undefined;
  const address = item?.address_local;
  const target = { name_en: ref?.name_en ?? v.name, name_local: ref?.name_local, address_local: address, lat: ref?.lat, lng: ref?.lng };
  const own = v.block ? undefined : ownStopId(v.key);
  const kind = v.stop.kind === "free" && own ? t.itinerary.edits.kinds.free : v.stop.kind && (t.itinerary.day.stopKinds[v.stop.kind] ?? v.stop.kind);
  const about = item && ref?.kind !== "transport" ? withoutSources(item.notes ?? item.summary) : undefined;
  const leg = ref?.kind === "transport" ? (ref.item as TransportLeg) : undefined;
  const canBook = v.booking?.state === "open" && ref && !people.readOnly;
  // Comments live on the stop's item (the same thread as its Explore sheet); family never get them.
  const canComment = !!ref && people.isTraveler;
  const commentCount = ref ? people.commentsFor(ref.id).length : 0;
  const d = t.itinerary.day.detour;

  const stepper = views.length > 1 && (
    <div className="mr-1 flex items-center" role="group" aria-label={t.itinerary.day.stopOf(k + 1, views.length)}>
      <button type="button" onClick={() => onIndex(k - 1)} disabled={k === 0} className="btn btn-ghost size-11 rounded-full p-0" aria-label={t.explore.sheet.previous} title={t.explore.sheet.previous} {...iconOnly("previous")}>
        <ChevronLeft size={20} />
      </button>
      <span className="min-w-10 text-center text-xs tabular-nums text-ink-3">
        {k + 1} / {views.length}
      </span>
      <button type="button" onClick={() => onIndex(k + 1)} disabled={k === views.length - 1} className="btn btn-ghost size-11 rounded-full p-0" aria-label={t.explore.sheet.next} title={t.explore.sheet.next} {...iconOnly("next")}>
        <ChevronRight size={20} />
      </button>
    </div>
  );

  // Each part once; the order depends on the moment (post-trip H3). On the road: the local-script card, the four actions,
  // the ticket, then edits, notes, journal and comments, with the planning material folded away. Planning: as before.
  const did = v.detour?.outcome ?? v.outcome;
  const canMark = !!(v.detour ?? v.key) && people.isTraveler && !people.readOnly;
  // Its photo with the credit; a tap gives the credit and "Request a new photo" (or "Request a photo" where a place has none yet).
  // A stop typed into the app takes a photo of its own, which follows it: nobody can look for one of a name someone typed. One picked from our list does not.
  const wanted = !!v.ref && itemWantsPhoto(v.ref.kind, v.ref.item as { id: string; kind?: string }, v.stop);
  // Where its pin can show a place photo, one can still be asked for there; their own is kept with the stop all the same, as its form keeps it.
  const keepsOwn = own && inPlace && (v.photo?.own || takesOwnPhoto(v.ref)) ? own : undefined;
  const ownPhoto = v.photo?.own || !wanted ? keepsOwn : undefined;
  const photo = <PlacePhoto itemId={wanted ? v.ref?.id : (keepsOwn ?? v.ref?.id)} name={v.name} photo={v.photo} wanted={!!ownPhoto || wanted} noRequest={!!ownPhoto} uploadTo={keepsOwn} onOpenChange={setPhotoOpen} />;
  // The stop's own key, so a reorder or a refresh never hands one stop's open dialog (and its typed reason) to another.
  const viewKey = v.key ?? v.detour?.key ?? `at-${k}`;
  const meta = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-ink-2">
      {v.stop.time && (
        <span className="inline-flex items-center gap-1.5 font-semibold tabular-nums text-ink">
          <Clock size={14} className="text-ink-3" aria-hidden /> <StopTime v={v} />
        </span>
      )}
      {kind && <span>{kind}</span>}
      {v.detour && <span className="italic">{t.itinerary.day.detour.label}</span>}
      {v.stop.group && <span>{t.common.list(groupNames(v.stop.group))}</span>}
      <span className="text-ink-3">{fmtDay(date)}</span>
      {v.booking && <BookingChip booking={v.booking} road={road} over={isOver(v, today)} />}
    </div>
  );
  // did we go? Any stop, from its own day onward, past ones too (travelers only; roadmap D.8, S-F17: never on a day still
  // to come). Family see a detour once it's Went, and stop seeing a stop that's Skipped.
  const wentSkip = canMark && (date <= today || (inPlace && did === "skipped")) && (
    <div className="flex flex-wrap items-center gap-2">
      {did && (
        <span className={clsx("inline-flex items-center gap-1.5 text-sm font-semibold", did === "done" ? "text-positive" : "text-ink-3")}>
          {did === "done" ? <Check size={15} strokeWidth={2.5} aria-hidden /> : <SkipForward size={15} aria-hidden />}
          {did === "done" ? t.itinerary.day.detour.went : inPlace ? t.itinerary.inPlace.didntGo : t.itinerary.day.detour.skipped}
        </span>
      )}
      <DetourActions view={v} size="md" />
      {!did && <span className="w-full text-xs text-ink-3">{v.detour ? t.itinerary.day.detour.familyNote : t.itinerary.day.detour.familySkipNote}</span>}
    </div>
  );
  // Skip, and today's and tomorrow's changes (C1), behind one "Change…" (post-trip UX U3); "Put back" on a dropped stop.
  const edits = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <EditedLine view={v} className="w-full" />
      {/* In the planning layout "Didn't go" is a button of its own just above. */}
      <StopChangeMenu view={v} date={date} noSkip={!trip} />
      <PutBack view={v} date={date} />
    </div>
  );
  // travel: the leg itself (times, airports, confirmation numbers)
  const legCard = leg && <LegCard leg={leg} today={today} showStatus={false} price="compact" />;
  const bookButton = canBook && (
    <button type="button" onClick={() => setBooking(true)} className="btn btn-primary btn-sm">
      <Check size={14} /> {t.common.act.booked}
    </button>
  );
  const directionsButton = hasDirections(target) && (
    <button type="button" onClick={() => setDirections(true)} className="btn btn-secondary btn-sm">
      <Navigation size={14} aria-hidden /> {t.itinerary.day.directions}
    </button>
  );
  const exploreLink = ref && (
    <Link to={ref.href} className="btn btn-secondary btn-sm">
      {t.itinerary.day.openInExplore} <ArrowRight size={14} aria-hidden />
    </Link>
  );
  // What the stop points at: a trip document (opened in the reader, named by its title), a page of the app, or another site.
  const stopLink = v.stop.link && <PlanLink href={v.stop.link} label={t.common.open} />;
  const swap = (
    <SuggestChangeButton quiet label={t.itinerary.day.swap} targetId={ref?.id ?? date} scope={ref ? "item" : "day"} itemName={ref ? v.name : `${fmtDay(date)} · ${v.name}`} city={city} date={date} />
  );
  // how to get here from the stop before: the full directions the timeline shortens
  const getThere = v.leg && (
    <div>
      <h3 className="subhead mb-1">{t.itinerary.day.getThere}</h3>
      <LegLine leg={v.leg} className="text-sm leading-relaxed text-ink-2" />
      {/* A drive in the hire car: the hire's confirmation, tap to copy (StopEssentials reads the hire through part_of). */}
      {v.drive && <BookingRefs targetId={v.drive.id} />}
    </div>
  );
  // An event folded before #131 kept its typed address in its notes too ("12 Rose St · Bring a dish"); the place's block shows it.
  const vNote = withoutAddress(v.note, address);
  const stopNotes = withoutAddress(v.stop.notes, address);
  const note = (vNote || stopNotes) && (
    <div className="space-y-2 text-sm leading-relaxed text-ink-2">
      {vNote && <p className="font-medium text-ink">{vNote}</p>}
      {stopNotes && stopNotes !== vNote && <p>{stopNotes}</p>}
    </div>
  );
  const aboutText = about && <ClampText lines={4} buttonClassName="mt-1 text-xs text-ink-3">{about}</ClampText>;
  // for a driver or a waiter
  // "Show the local name" only on a trip with a local script (as ItemSheet does); else "Name and address".
  const boxTitle = tripSettings().localScript ? t.explore.sheet.showLocalName : t.explore.sheet.nameAndAddress;
  const chinese = (ref?.name_local || address) && (
    <section aria-label={boxTitle} className="rounded-xl border border-line bg-sunken/60 px-3.5 py-3">
      <h3 className="subhead">{boxTitle}</h3>
      <div className="mt-1 space-y-1">
        {ref?.name_local && <AddressLine address={ref.name_local} what="name" large onCopied={() => track("stop.copy_address", { detail: "sheet" })} />}
        {address && <AddressLine address={address} large onCopied={() => track("stop.copy_address", { detail: "sheet" })} />}
      </div>
    </section>
  );
  // Where the idea came from and why: first thing under the title, no disclosure to open (travelers and family alike).
  const origin = item && ref?.kind !== "transport" && ref?.kind !== "destination" ? <SourceLine item={item as SourceFields} className="[&_p]:leading-snug" /> : null;
  const posts = ref && ref.kind !== "destination" && <ItemPosts itemId={ref.id} date={date} />;
  // Comments: a section low in the sheet, folded until asked for (travelers only).
  const chat = canComment && (
    <Disclosure title={t.explore.sheet.comments} count={commentCount || undefined} className="border-t border-line pt-1">
      <p className="mb-2 text-xs text-ink-3">{t.collab.comments.audience}</p>
      <CommentThread targetId={ref.id} />
    </Disclosure>
  );

  const markTo = (o: StopOutcomeState | null) => {
    const key = v.detour?.key ?? v.key;
    if (key) mark({ key, date, time: v.stop.time }, o);
  };
  const tripActions = (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-2">
        <button type="button" disabled={!hasDirections(target)} onClick={() => setDirections(true)} className={ACTION_TILE}>
          <Navigation size={TILE_ICON} className="text-accent" aria-hidden />
          {t.itinerary.day.directions}
        </button>
        <button
          type="button"
          disabled={!canMark}
          aria-pressed={did === "done"}
          aria-label={did ? d.undoFor(v.name) : d.wentTo(v.name)}
          onClick={() => markTo(did ? null : "done")}
          className={clsx(ACTION_TILE, did === "done" && "text-positive")}
        >
          {did === "skipped" ? <SkipForward size={TILE_ICON} aria-hidden /> : <Check size={TILE_ICON} strokeWidth={2.5} className="text-positive" aria-hidden />}
          {did === "skipped" ? (inPlace ? t.itinerary.inPlace.didntGo : d.skipped) : d.went}
        </button>
        <PaidButton itemId={ref?.id} date={date} variant="tile" />
        <PhotoButton itemId={ref?.id} date={date} variant="tile" />
      </div>
    </div>
  );

  return (
    <>
      <Dialog open={open} onClose={() => onIndex(null)} title={v.name} variant="side" toolbar={stepper}>
        {trip ? (
          <div key={viewKey} className="flex flex-col gap-4 pb-2" data-layout="trip">
            {origin}
            {chinese}
            {meta}
            {tripActions}
            {edits}
            {ref && <ToPayNote targetId={ref.id} />}
            {ref && <BookingRefs targetId={ref.id} />}
            {legCard}
            {bookButton && <div>{bookButton}</div>}
            {/* A stop's own photo is not about a place: it stays open, above the rest. */}
            {ownPhoto && photo}
            {stopLink && <div>{stopLink}</div>}
            {getThere}
            {note}
            {posts}
            {chat}
            {(!ownPhoto || aboutText || ref) && (
              <Disclosure title={t.itinerary.day.aboutPlace} className="border-t border-line pt-1">
                <div className="space-y-4">
                  {!ownPhoto && photo}
                  {aboutText && <div className="text-sm leading-relaxed text-ink-2">{aboutText}</div>}
                  <div className="flex flex-wrap items-center gap-2">
                    {exploreLink}
                    {swap}
                  </div>
                </div>
              </Disclosure>
            )}
          </div>
        ) : (
          <div key={viewKey} className="flex flex-col gap-4 pb-2" data-layout="planning">
            {/* 1. what it looks like (no photo, no empty frame) */}
            {photo}
            {/* 2. when, what kind, booked? */}
            {meta}
            {origin}
            {wentSkip}
            {edits}
            {ref && <ToPayNote targetId={ref.id} />}
            {legCard}
            {/* 3. what to do: book, go, read more, swap */}
            <div className="flex flex-wrap items-center gap-2">
              {bookButton}
              {directionsButton}
              {stopLink}
              {exploreLink}
              {swap}
            </div>
            {getThere}
            {/* 4. the note, then what the place is */}
            {(note || aboutText) && (
              <div className="space-y-2 text-sm leading-relaxed text-ink-2">
                {note}
                {aboutText}
              </div>
            )}
            {/* 5. for a driver or a waiter */}
            {chinese}
            {posts}
            {chat}
          </div>
        )}
      </Dialog>
      {directions && <DirectionsSheet open={directions} onClose={() => setDirections(false)} place={target} />}
      {booking && ref && <BookingReportDialog open={booking} onClose={() => setBooking(false)} targetId={ref.id} itemName={ref.name_en} defaultProvider={v.booking?.state === "open" ? v.booking.provider : undefined} />}
    </>
  );
}

/** Notes without a leading copy of the place's own address ("12 Rose St · Bring a dish" → "Bring a dish"; the address alone → nothing). */
export const withoutAddress = (notes?: string, address?: string): string | undefined => {
  if (!notes || !address) return notes;
  const n = notes.trim();
  if (n === address.trim()) return undefined;
  const lead = `${address.trim()} · `;
  return n.startsWith(lead) ? n.slice(lead.length).trim() || undefined : notes;
};

/** Drops research bookkeeping ("(source: …, checked 2026-09-30)") from notes shown to the group. */
export const withoutSources = (text?: string) =>
  text?.replace(/\s*\((?:sources?|checked)\b[^()]*(?:\([^()]*\)[^()]*)*\)/gi, "").trim() || undefined;

