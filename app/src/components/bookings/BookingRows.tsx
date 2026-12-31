import { useOnTheRoad } from "@/lib/on-the-road";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { fmtCutoff } from "@/lib/deadline";
import { cancelDeadline } from "@/shared/deadline";
import { Check, ChevronRight, Paperclip } from "lucide-react";
import type { ReactNode } from "react";
import { t } from "@/i18n";
import { namesOfTokens } from "@/lib/roster";
import { IconTile } from "@/components/IconTile";
import { DotList, tileFor } from "@/components/itemView";
import type { BookedRow } from "@/components/collab/bookings";
import { bookingAct, bookingWho, ownDay, type ToBook } from "@/lib/before-trip";
import { actWords, bookingState, forWords, roadState, shortWords } from "@/lib/left-words";
import { ItemState } from "@/components/ItemState";
import { AvatarStack } from "@/components/Avatar";
import { journeyLine } from "@/lib/journey-labels";
import { useJourneyTimes } from "@/lib/journey-zones";
import { cityName, legRoute, useCities, type IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import type { JourneyTimes } from "@/shared/journey-times";
import { parseSegments } from "@/shared/segments";
import type { TransportLeg } from "@/shared/schema";
import { LEG_ICON } from "@/components/transport/legs";
import { fmtDue } from "@/lib/to-pay";
import { stillToPay } from "@/shared/to-pay";

/** City label for line 2 (slugs outside the city list, like "faraway", get a capital). */
export const cityLabel = (cities: ReturnType<typeof useCities>, slug?: string) => {
  if (!slug) return null;
  const n = cityName(cities, slug).en;
  return n.charAt(0).toUpperCase() + n.slice(1);
};

/** Row and sheet title: a leg's route alone ("Faraway → Lisbon"; its flight numbers show under it), else the item's name. */
export const bookingTitle = (e?: IndexedItem) => (!e ? t.money.bookings.aBooking : e.kind === "transport" ? legRoute(e.item as TransportLeg) : e.name_en);

/** The row's tile: a leg shows how we travel (plane, train), anything else its kind. */
export function bookingTile(e?: IndexedItem) {
  const tile = tileFor(e?.kind);
  return e?.kind === "transport" ? { ...tile, icon: LEG_ICON[(e.item as TransportLeg).kind] ?? tile.icon } : tile;
}

/** A leg's times and flights for line 2: ["08:40 → 20:30", "CX134 · CX312"]. */
export function legFacts(leg: TransportLeg, journey?: JourneyTimes): string[] {
  const line = journeyLine(leg, journey);
  const times = line.times && `${line.times}${line.mark}`;
  const segs = parseSegments(leg.segments);
  const numbers = segs ? segs.map((x) => x.number).join(" · ") : leg.number && leg.number.length <= 8 ? leg.number : undefined;
  return [times, numbers].filter((x): x is string => !!x);
}

/** "3 drives" on a car hire (else "3 legs"): the legs that ride on a booking. */
export const partsLabel = (e: IndexedItem | undefined, parts?: TransportLeg[]) =>
  parts?.length ? (e?.kind === "transport" && (e.item as TransportLeg).kind === "car" ? t.money.bookings.drives(parts.length) : t.money.bookings.legs(parts.length)) : undefined;

/**
 * The shared two-line row: kind tile, title, one quiet meta line, a chevron.
 * Tapping opens the booking's sheet; nothing expands inline. The title is cut to a line or two, except in a row narrow for
 * its text size (under 20rem: large text), where it is shown whole (roadmap D.18).
 */
function Row({ id, tile, title, meta, aside, control, onOpen, selected, muted }: { id: string; tile: ReturnType<typeof tileFor>; title: string; meta: ReactNode[]; aside?: ReactNode; /** its own control beside the row button (the owner), never inside it */ control?: ReactNode; onOpen: () => void; selected?: boolean; /** a maybe: quieter than the chosen rows */ muted?: boolean }) {
  return (
    <div className={clsx("@container flex w-full flex-wrap items-center transition-colors duration-(--motion-fast) hover:bg-sunken", selected && "bg-accent-soft")}>
      <button type="button" id={id} aria-haspopup="dialog" onClick={onOpen} className="group flex min-w-0 flex-1 scroll-mt-24 items-center gap-3 py-3 pr-1 pl-3.5 text-left">
        <IconTile icon={tile.icon} tone={tile.tone} className={clsx(muted && "opacity-60")} />
        <span className="block min-w-0 flex-1">
          <span className={clsx("line-clamp-2 text-copy leading-snug [overflow-wrap:anywhere] sm:line-clamp-1 @max-[20rem]:line-clamp-none!", muted ? "font-medium text-ink-2" : "font-semibold text-ink")} title={title}>{title}</span>
          <span className="mt-0.5 block text-meta leading-snug text-ink-3">
            <DotList parts={meta} />
          </span>
        </span>
        {aside}
        {!control && <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />}
      </button>
      {/* One action per row: on a phone it sits under the row's words, lined up with the title (D.4), or from the row's
          edge (pl-3.5) when the row is narrow for its text size (large text, D.18). */}
      {control && <span className="flex shrink-0 items-center py-2 pr-3 max-sm:basis-full max-sm:pt-0 max-sm:pl-[calc(40px+1.625rem)] max-sm:@max-[17rem]:pl-3.5">{control}</span>}
    </div>
  );
}

/**
 * Line 2, in the same words as Prepare's list and Home (roadmap D.8): the status part (To book, Alex is booking, 3 days
 * late), the one date to act on ("Book by Wed 20 Jan", "Book before Tue 9 Feb", "Open now"), what that date is for
 * ("Check-in Tue 9 Feb"), then who still has to book or the city (none under a city heading). A maybe leads with a
 * "Maybe" label. The row's one action is "I booked this"; who is booking is said in the booking's sheet.
 */
export function ToBookRow({ item, today, onOpen, onBook, selected, showCity = true }: { item: ToBook; today: string; onOpen: () => void; /** "I booked this" */ onBook?: () => void; selected?: boolean; showCity?: boolean }) {
  const cities = useCities();
  const people = usePeople();
  const e = item.entry;
  const act = bookingAct(item, today);
  const who = bookingWho(item, people.itemOwners.get(e.id), people.isMe);
  const clear = useSwitch("clear-pages");
  const full = bookingState(who, act.late);
  const road = useOnTheRoad();
  const short = road ? { ...roadState(who), when: forWords(ownDay(act)) } : clear ? shortWords({ ...full, when: actWords(act.act, act.date) }) : undefined;
  const st = short ?? full;
  const city = cityLabel(cities, e.city);
  const title = bookingTitle(e);
  return (
    <Row
      id={`tobook-${e.id}`}
      control={
        !item.maybe && onBook && people.isTraveler ? (
          <button type="button" disabled={people.readOnly || !people.online} onClick={onBook} aria-label={`${t.common.act.booked}: ${title}`} className="btn btn-secondary btn-sm">
            <Check size={14} aria-hidden /> {t.common.act.booked}
          </button>
        ) : undefined
      }
      tile={bookingTile(e)}
      title={title}
      onOpen={onOpen}
      selected={selected}
      muted={item.maybe}
      meta={[
        item.maybe && (
          <span key="maybe" title={t.money.bookings.maybeWhy} className="rounded-full border border-line-strong px-1.5 text-xs font-medium text-ink-2">
            {t.money.bookings.maybe}
            <span className="sr-only">: {t.money.bookings.maybeWhy}</span>
          </span>
        ),
        <ItemState key="st" state={st.state} words={st.words} className="align-[-2px]" />,
        ...(short ? [short.when] : [actWords(act.act, act.date), forWords(act.forDate)]).filter(Boolean).map((x) => (
          // One line while it fits; wraps within itself only when wider than the row (large text, roadmap D.18).
          <span key={x} className="inline-block max-w-full">
            {x}
          </span>
        )),
        item.stillToBook?.length ? t.money.bookings.stillToBook(namesOfTokens(item.stillToBook)) : clear ? undefined : who.kind === "each" ? t.common.state.eachOwn : who.kind === "nobody" ? t.common.state.nobody : undefined,
        showCity && city,
        partsLabel(e, item.parts),
      ].filter(Boolean)}
    />
  );
}

/**
 * Booked rows sit under a date heading, so line 2 says what you need on the day:
 * a leg's times and flight numbers (08:40 → 20:30 · CX134 · CX312), else city · who it's booked with.
 * Avatars = who the bookings cover; paperclip = tickets attached.
 */
export function BookedListRow({ row, onOpen, selected }: { row: BookedRow; /** re-renders the row as the day changes */ today: string; onOpen: () => void; selected?: boolean }) {
  const cities = useCities();
  const people = usePeople();
  const timesOf = useJourneyTimes();
  const e = row.entry;
  const city = cityLabel(cities, e?.city);
  const files = people.filesFor(row.targetId).length;
  const deadline = cancelDeadline(row.cancel, Date.now());
  const b = t.money.bookings;
  const covered = namesOfTokens([...new Set(row.tickets.flatMap((g) => g.travelers))]);
  // Expected, not paid: "€790 to pay" in highlight (src/shared/to-pay.ts).
  const due = stillToPay(row.tickets.flatMap((g) => g.reports));
  return (
    <Row
      id={`booked-${row.targetId}`}
      tile={bookingTile(e)}
      title={bookingTitle(e)}
      onOpen={onOpen}
      selected={selected}
      meta={[
        // First, so a phone's one line never cuts it off: the amount still to pay (tap the row to mark it paid).
        due.length > 0 && (
          <span key="p" className="font-medium tabular-nums text-highlight">
            {t.money.toPay.dayChip(due.map((d) => fmtDue(d.amount, d.currency)).join(" + "))}
          </span>
        ),
        ...(e?.kind === "transport" ? legFacts(e.item as TransportLeg, timesOf(e.item as TransportLeg)) : [city, row.provider && (t.money.sources[row.provider] ?? row.provider)]),
        partsLabel(e, row.parts),
        deadline?.open && (
          <span key="c" className="font-medium text-highlight">
            {b.freeCancelTill(fmtCutoff(deadline))}
          </span>
        ),
      ].filter(Boolean)}
      aside={
        <>
          {covered.length > 0 && (
            <span className="hidden shrink-0 min-[23.75rem]:inline-flex" role="img" aria-label={t.transport.travelers(covered)}>
              <AvatarStack names={covered} size={20} />
            </span>
          )}
          {files > 0 && (
            <span className="inline-flex shrink-0 items-center gap-0.5 text-xs tabular-nums text-ink-3" role="img" aria-label={b.tickets(files)} title={b.tickets(files)}>
              <Paperclip size={14} aria-hidden />
              {files}
            </span>
          )}
        </>
      }
    />
  );
}

/** A group of rows in one card, with an optional small heading. */
export function RowGroup({ title, count, tone, children, className, flush }: { title?: ReactNode; count?: number; tone?: string; children: ReactNode; className?: string; /** no card chrome (inside the calendar card) */ flush?: boolean }) {
  return (
    <section className={className}>
      {title && (
        <h2 className={clsx("mb-2 flex items-center gap-1.5 text-sm font-semibold", tone ?? "text-ink")}>
          {title}
          {count != null && <span className="font-normal text-ink-3">· {count}</span>}
        </h2>
      )}
      <ul className={clsx("divide-y divide-line overflow-hidden", flush ? "-mx-3.5" : "card")}>{children}</ul>
    </section>
  );
}
