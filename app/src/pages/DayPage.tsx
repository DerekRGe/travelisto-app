/** /itinerary/:date: one day as a photo timeline; each stop opens a sheet (photo, Chinese address, directions, booking, swap). Map, other travel and notes are one tap away. */
import { useOnTheRoad } from "@/lib/on-the-road";
import { useStopsSettle } from "@/components/itinerary/use-settle";
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { ArrowDownUp, Check, ChevronLeft, ChevronRight, Compass, Map as MapIcon, PencilLine, Plus, Undo2, Wallet } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { Back } from "@/components/Back";
import { EditPlanLink } from "@/components/planedit/EditPlanLink";
import { editHref } from "@/lib/plan-links";
import { BookingReportDialog } from "@/components/BookingReportDialog";
import { CommentThread } from "@/components/CommentThread";
import { OpenChanges, SuggestChangeButton } from "@/components/collab/SuggestChange";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { TripMap, type MapPin } from "@/components/Map";
import { DayPosts } from "@/components/family/ItemPosts";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { Photo } from "@/components/Photo";
import { Skeleton, SkeletonList } from "@/components/Skeleton";
import { DayStatusBadge } from "@/components/StatusBadge";
import { bookAheadFor, legsOn, stillOpen, type BookItem } from "@/components/itinerary/helpers";
import { DayZoneLine } from "@/components/itinerary/DayZoneLine";
import { SleepLine } from "@/components/itinerary/SleepLine";
import { DayHours } from "@/components/itinerary/Availability";
import { DayHistory, DayWordsDialog, QuickAddStop } from "@/components/itinerary/DayInPlace";
import { useSwitch } from "@/lib/switches";
import { nightOf } from "@/lib/nights";
import { isGhost, splitStopTitle, StopSheet, StopTimeline, type Leg, type StopBooking, type StopView } from "@/components/itinerary/Timeline";
import { dayMap, mapStops } from "@/components/itinerary/dayPins";
import { moved, ReorderList } from "@/components/itinerary/ReorderList";
import { type AddAt, AddStopDialog } from "@/components/itinerary/AddStop";
import { blockInfo, blockName } from "@/components/itinerary/blockView";
import { AddHereButton, DayEditNote, PutBack, RetimeStop, StopChangeMenu, type TimedStop } from "@/components/itinerary/StopEdits";
import { DayWeather, WeatherRow } from "@/components/itinerary/Weather";
import { LegCard } from "@/components/transport/legs";
import { useContent } from "@/lib/content";
import { estimateTravel } from "@/lib/geo";
import { fmtDate, fmtDay, relDays } from "@/lib/dates";
import { imageFor, stopImage } from "@/lib/images";
import { dayBlocksOf } from "@/shared/blocks";
import { orderApplies } from "@/shared/stop-order";
import { useCanEditDay, useDayPlan } from "@/lib/day-plan";
import { track } from "@/lib/track";
import { useNow } from "@/lib/clock";
import { scrollBehavior } from "@/lib/motion";
import { tripMinutes, nowNext } from "@/lib/now-next";
import { useStopMinutes } from "@/lib/stop-clock";
import { isOptionalTitle, stopKeys, withoutOptionalMark } from "@/shared/stops";
import { needsReview, plannedTitle, timeBetween } from "@/shared/stop-edits";
import type { TransportLeg } from "@/shared/schema";
import { cityName, isBooked, itemHref, useCities, useItemIndex } from "@/lib/items";
import { assistantRuns } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { useToday, useTripDays } from "@/lib/trip";
import { fmtDue, useToPay } from "@/lib/to-pay";
import { openPayDialog } from "@/components/bookings/PayDueDialog";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { DocRoute } from "./DocPage";

/** Split build-generated day HTML into the intro and its h2 sections (Tips, Backup, To book…). */
function splitSections(html: string): { intro: string; sections: { id: string; title: string; html: string }[] } {
  const parts = html.split(/(?=<h2[\s>])/);
  const intro = parts[0].startsWith("<h2") ? "" : parts.shift()!;
  const sections = parts.map((p, i) => {
    const m = p.match(/^<h2([^>]*)>([\s\S]*?)<\/h2>/);
    const id = m?.[1].match(/id="([^"]+)"/)?.[1] ?? `section-${i}`;
    const title = (m?.[2] ?? "").replace(/<[^>]+>/g, "").trim() || t.itinerary.day.moreSection;
    return { id, title, html: m ? p.slice(m[0].length) : p };
  });
  return { intro: intro.trim(), sections };
}

export default function DayPage() {
  const { date = "" } = useParams();
  const days = useTripDays();
  const cities = useCities();
  const index = useItemIndex();
  const { data, status, reload } = useContent();
  const people = usePeople();
  const today = useToday();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string | null>(null);
  const location = useLocation();
  // The open stop is in the URL (#stop-3), like Explore's sheets: Back closes it and the link opens it.
  const stopHash = location.hash.match(/^#stop-(\d+)$/);
  const openStop = stopHash ? Number(stopHash[1]) - 1 : null;
  const setOpenStop = (k: number | null) => {
    const pushed = (location.state as { stop?: boolean } | null)?.stop;
    if (k == null) {
      if (pushed) navigate(-1);
      else navigate({ hash: "" }, { replace: true, preventScrollReset: true });
    } else navigate({ hash: `stop-${k + 1}` }, { replace: openStop != null, preventScrollReset: true, state: { ...(location.state as object), stop: true } });
  };
  const touch = useRef<{ x: number; y: number } | null>(null);
  // The day's title has scrolled under the pinned bar: show it there instead.
  const headRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // A header photo that cannot load folds away to the plain header, as other photos do (D.1, S-F18); back online it is tried again.
  const [heroGone, setHeroGone] = useState<string>();
  useEffect(() => {
    const again = () => setHeroGone(undefined);
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-observe when the day (and so the header element) changes
  useEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting), { rootMargin: "-120px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [date, data]);

  const i = days.findIndex((d) => d.date === date);
  const d = days[i];
  const stops = useMemo(() => d?.day?.stops ?? [], [d]);

  const { hotel } = nightOf(data, date);
  const book = useMemo(
    () => bookAheadFor(data, date, stops.map((s) => s.ref).filter((x): x is string => !!x), people),
    [data, date, stops, people],
  );
  const prose = useMemo(() => splitSections(d?.day?.html ?? ""), [d?.day?.html]);
  const toPay = useToPay();
  const hotelDue = hotel ? toPay.filter((x) => x.target_id === hotel.id && x.due === date) : [];

  // Keys come from the day file's order; the group's saved order (dragged in Reorder) and today's and tomorrow's
  // edits are laid over it (src/shared/stop-edits.ts), with dropped and moved-away stops kept as struck-through ghosts.
  const keys = useMemo(() => stopKeys(date, stops), [date, stops]);
  const saved = people.stopOrders.get(date);
  const order = saved && orderApplies(saved, data?.generatedAt) ? saved : undefined;
  const plan = useDayPlan(date, { ghosts: true });
  const reordered = plan.stops.some((p) => p.reordered);
  // Home's "Edit day" opens the day in edit mode (?edit=1).
  const [editing, setEditing] = useState(() => new URLSearchParams(location.search).get("edit") === "1");
  const canEdit = useCanEditDay(date);
  // Changing the day on the day itself (DayInPlace.tsx): "Edit day" turns the stops into short rows, each the way to its own form.
  const inPlace = useSwitch("day-in-place");
  const here = inPlace && canEdit;
  const clear = useSwitch("clear-pages");
  const [words, setWords] = useState(false);
  // Another day: whatever was open belongs to the one before.
  const [shownDate, setShownDate] = useState(date);
  if (shownDate !== date) {
    setShownDate(date);
    setWords(false);
    if (inPlace) setEditing(false);
  }
  // The add dialog, open with where in the day the new stop goes (the "+" between stops, or the end of the list).
  const [adding, setAdding] = useState<AddAt | null>(null);

  // Each stop with its photo, the way there from the stop before (researched `travel` while it still follows
  // the stop it did in the plan, else a map estimate) and whether it still needs booking.
  const views = useMemo(() => {
    let prev: { stop: (typeof plan.stops)[number]["stop"]; at?: { lat: number; lng: number } } | undefined;
    return plan.stops.map((p, k): StopView => {
        const s = p.stop;
        const ghost = !!(p.dropped || p.movedOut);
        const before = prev;
        const ref = s.ref ? index.get(s.ref) : undefined;
        // A block (src/shared/blocks.ts): its places in walking order from the stop before; the route meets it at its first place.
        const block = Array.isArray(s.refs) ? blockInfo(p.key, s, index, before?.at, p.memberOutcomes) : undefined;
        const at = block ? block.point : ref?.lat != null && ref.lng != null ? { lat: ref.lat, lng: ref.lng } : undefined;
        // A skipped stop isn't somewhere we were: the way to the next stop is estimated from the one before it.
        if (!ghost && p.outcome !== "skipped") prev = { stop: s, at };
        let leg: Leg | undefined = p.travelKept ? s.travel : undefined;
        // The drive or ride those words describe (`travel_ref`): its booking (a hire's, for a drive in the hire car) shows with them.
        const via = leg && s.travel_ref ? index.get(s.travel_ref) : undefined;
        const drive = via?.kind === "transport" ? (via.item as TransportLeg) : undefined;
        // No map estimate around a flight or transfer: those stops often follow different people.
        if (before && !ghost && !leg && s.kind !== "transport" && before.stop.kind !== "transport" && before.at && at) leg = estimateTravel(before.at, at);
        const b = ref && book.find((x) => x.id === ref.id);
        // A leg some travelers still have to book isn't booked yet (lib/booked.ts sets the status once everyone has).
        const booked = ref && ((ref.status && isBooked(ref.status)) || (ref.kind !== "transport" && people.bookingsFor(ref.id).length > 0));
        // Still to pay on it (a hotel paid at check-in): on its check-in day's stop, travelers only.
        const due = ref && toPay.filter((d) => d.target_id === ref.id && (!d.due || d.due === date));
        const booking: StopBooking | undefined = booked
          ? { state: "booked", ...(due?.length ? { toPay: due.map((d) => fmtDue(d.amount, d.currency)).join(" + ") } : {}) }
          : b && stillOpen(b)
            ? { state: "open", book_by: b.book_by, booking_opens: b.booking_opens && b.booking_opens > today ? b.booking_opens : undefined, provider: b.provider }
            : undefined;
        // An optional stop says so with its layout (a detour off the line), so its title drops the word.
        const optional = s.optional || isOptionalTitle(s.title);
        const title = optional ? withoutOptionalMark(s.title) : s.title;
        const key = p.key;
        const outcome = p.outcome;
        const detour = optional ? { key, outcome } : undefined;
        const notes = p.noted?.note ?? s.notes;
        return { key, moved: p.reordered, plan: p, ...(optional ? {} : { outcome }), stop: s, ref, photo: stopImage(data, s, ref, key), leg: !ghost && (k > 0 || typeof leg === "string") ? leg : undefined, ...(drive && !ghost ? { drive } : {}), booking, detour, ...(block ? { block } : {}), ...splitStopTitle(title), ...(block ? { name: blockName(title) } : {}), ...(notes && (p.noted || !/[(（]/.test(title)) ? { note: notes } : {}) };
      });
  }, [plan, index, book, people, data, today, toPay, date]);

  // A place inside a block, open in its own sheet (‹ › step through the block's places): the block's index and the row's.
  const [placeOpen, setPlaceOpen] = useState<{ k: number; i: number } | null>(null);
  const placeViews = useMemo((): StopView[] => {
    const v = placeOpen ? views[placeOpen.k] : undefined;
    if (!v?.block || !v.key) return [];
    const blockKey = v.key;
    return v.block.rows.map((r) => {
      const stop = { title: r.item?.name_en ?? r.id, kind: v.stop.kind, ...(r.item ? { ref: r.id } : {}) };
      return { stop, ref: r.item, photo: r.item ? stopImage(data, stop, r.item) : undefined, name: r.item?.name_en ?? r.id, key: r.key, ...(r.outcome ? { outcome: r.outcome } : {}), member: { blockKey, itemId: r.id } };
    });
  }, [placeOpen, views, data]);
  // "Change time" from the toast after an add.
  const [retiming, setRetiming] = useState<TimedStop | null>(null);
  // The day's blocks, for Add a stop (a shop picked there goes into one).
  const dayBlocks = useMemo(() => dayBlocksOf(plan.stops, (id) => index.get(id)), [plan.stops, index]);

  // Today: the stop happening now and the next one (lib/now-next.ts), marked on the timeline.
  const now = useNow();
  const isToday = date === today;
  const minutesOf = useStopMinutes(date);
  const nn = useMemo(() => (isToday ? nowNext(plan.stops, { minutes: tripMinutes(now), me: people.me, minutesOf }) : undefined), [isToday, plan.stops, now, people.me, minutesOf]);
  const marks = nn && { now: nn.now?.key, next: nn.next?.key };
  // Opening today scrolls to what's next (once per visit, not while a stop's sheet is open).
  const scrolledTo = useRef<string | null>(null);
  const target = nn?.now?.key ?? nn?.next?.key;
  useEffect(() => {
    if (!target || scrolledTo.current === date || location.hash) return;
    scrolledTo.current = date;
    const el = document.querySelector(`[data-stop-key="${CSS.escape(target)}"]`);
    el?.scrollIntoView?.({ block: "center", behavior: scrollBehavior() });
  }, [target, date, location.hash]);

  // The stops that are in the day now (dropped and moved-away ones are shown struck through, but can't be dragged).
  const live = useMemo(() => views.filter((v) => !isGhost(v)), [views]);
  // Drop: save the day's keys in the new order for everyone, added stops and stops moved in included; a dropped or moved-away
  // stop keeps its place in the list. Back in the plan's own order (no edits, as the file has it) clears the order.
  const moveStop = (a: number, b: number) => {
    const order = moved(
      live.map((v) => v.key!),
      a,
      b,
    );
    let n = 0;
    const next = plan.stops.map((p) => (p.dropped || p.movedOut ? p.key : order[n++]));
    const reset = next.length === keys.length && next.every((k, i) => k === keys[i]);
    void people.setStopOrder(date, reset ? null : next, { toast: reset ? t.people.done.orderReset : t.people.done.reordered }).catch(() => {});
  };
  // Edited days can be dragged too (added stops are in the saved order); a split day (stops with a `group`) can't.
  const canReorder = people.isTraveler && !people.readOnly && live.length > 1 && !stops.some((s) => s.group) && live.every((v) => !!v.key);
  /** Open the add dialog after the `k`th stop of the day (-1: before the first): its time sits between its neighbours, and the list is ordered by distance from the stop above (else the hotel, else the city centre). */
  const openAdd = (k: number) => {
    const above = live[k]?.stop;
    const below = live[k + 1]?.stop;
    const at = (id?: string) => (id ? index.get(id) : undefined);
    const aboveBlock = live[k]?.block?.point;
    const spot = [aboveBlock, at(above?.ref), hotel, at(city ? `dest-${city}` : undefined)].find((x) => x?.lat != null && x.lng != null);
    // The day's other stops (and blocks), for walkable groups of shops near them.
    const near = live.flatMap((v) => {
      const p = v.block?.point ?? (v.ref?.lat != null && v.ref.lng != null && v.stop.kind !== "transport" ? { lat: v.ref.lat, lng: v.ref.lng } : undefined);
      return p ? [p] : [];
    });
    setAdding({
      time: timeBetween(above?.end ?? above?.time, below?.time),
      from: spot && spot.lat != null && spot.lng != null ? { lat: spot.lat, lng: spot.lng } : undefined,
      above: above && { time: above.time, end: above.end },
      below: below && { time: below.time },
      near,
    });
  };
  const groups = useMemo(() => [...new Set(stops.flatMap((s) => (s.group ? [s.group] : [])))], [stops]);

  // The stops keep their places as Edit day opens and closes around them.
  const hold = useStopsSettle(editing, clear);
  const { pins, lines, unplotted } = useMemo(() => {
    const extra: MapPin[] =
      hotel?.lat != null && hotel.lng != null
        ? [{ id: hotel.id, lat: hotel.lat, lng: hotel.lng, label: hotel.name_en, labelLocal: hotel.name_local, sublabel: t.itinerary.day.overnight, kind: "hotel", icon: "hotel", href: itemHref("hotel", hotel.id), showLabel: true }]
        : [];
    // Every stop, dropped ones included, so pin `stop-<k>` is the timeline's stop k and the numbers match it.
    return dayMap(mapStops(plan.stops), index, extra, { date });
  }, [plan.stops, index, hotel, date]);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return <DocRoute />;
  if (!data && status === "error") return <LoadError onRetry={reload} />;
  if (!data)
    return (
      <div className="space-y-4">
        <Skeleton className="h-16" />
        <SkeletonList rows={4} />
      </div>
    );
  if (!d)
    return (
      <EmptyState
        title={t.itinerary.day.notTripDay}
        body={t.itinerary.day.notTripDayBody}
        action={
          <Link className="btn btn-secondary" to="/itinerary">
            {t.itinerary.day.itinerary}
          </Link>
        }
      />
    );

  const c = d.city === "transit" ? { en: t.itinerary.inTransit, zh: undefined } : cityName(cities, d.city);
  const prev = days[i - 1];
  const next = days[i + 1];
  const city = d.city !== "transit" ? d.city : undefined;
  // Say each thing once: legs that are already stops open from their card, bookings show on their card,
  // and the notes drop their "To book" list when the cards carry it.
  // A drive is the way to a stop (`travel_ref`), shown between the cards: not "more travel" either.
  const stopRefs = new Set(stops.flatMap((s) => [s.ref, s.travel_ref]).filter(Boolean));
  const otherLegs = legsOn(data, date).filter((l) => !stopRefs.has(l.id));
  const otherBook = book.filter((b) => stillOpen(b) && !stopRefs.has(b.id));
  const notes = prose.sections.filter((s) => !(s.id === "to-book" && book.length > 0));
  // A logo isn't a picture of the day.
  const photoViews = views.filter((v) => v.photo && v.photo.kind !== "logo");
  // The header shows what the day is about: the chosen `hero`, else its first sight or activity, else the
  // town itself. A meal or a hotel only heads the page when there's nothing else.
  const scenic = (v: StopView) => v.photo && (v.stop.kind === "sight" || v.stop.kind === "activity" || v.stop.kind === "show");
  const heroPick =
    imageFor(data, d.day?.hero) ??
    photoViews.find(scenic)?.photo ??
    (city ? imageFor(data, `dest-${city}`) : undefined) ??
    photoViews.find((v) => v.photo && v.stop.kind !== "transport")?.photo ??
    photoViews.find((v) => v.photo)?.photo;
  const hero = heroPick && heroPick.file !== heroGone ? heroPick : undefined;

  const onTouchStart = (e: React.TouchEvent) => {
    const el = e.target as HTMLElement;
    touch.current = el.closest(".maplibregl-map, .table-scroll, textarea, input, dialog, [data-reorder]") ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s = touch.current;
    touch.current = null;
    if (!s) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const dy = e.changedTouches[0].clientY - s.y;
    if (Math.abs(dx) > 90 && Math.abs(dy) < 45) {
      const to = dx < 0 ? next : prev;
      if (to) navigate(`/itinerary/${to.date}`, { replace: true });
    }
  };

  const fold = clear ? ("inset" as const) : ("card" as const);
  // Each stop carries its own Booked chip, so the day doesn't repeat it.
  const dayBadge = d.status && !["planned", "booked", "confirmed"].includes(d.status) && <DayStatusBadge status={d.status} />;
  const title = d.title ?? (c.en || t.itinerary.toBePlanned);
  // A new stop starts after the last one that says when it ends (or starts).
  const lastStop = live.at(-1)?.stop;
  const lastTime = timeBetween(lastStop?.end ?? lastStop?.time, undefined);
  const arranging = editing && canEdit;
  const suggest = (className?: string) => (
    <SuggestChangeButton
      className={className}
      quiet={!className}
      scope="day"
      targetId={d.date}
      itemName={`${fmtDay(d.date)}${d.title ? ` · ${d.title}` : ""}`}
      city={city}
      date={d.date}
    />
  );
  const dueLine = (due: (typeof hotelDue)[number]) =>
          people.isTraveler && !people.readOnly ? (
            <button key={due.report.id} type="button" onClick={() => openPayDialog(due.report.id)} aria-label={`${t.money.toPay.dayChip(fmtDue(due.amount, due.currency))}. ${t.money.toPay.dialogTitle}`} className="hit -my-1 inline-flex items-center gap-1 py-1 font-medium tabular-nums text-highlight underline decoration-highlight/40 underline-offset-2">
              <Wallet size={16} className="shrink-0" aria-hidden /> {t.money.toPay.dayChip(fmtDue(due.amount, due.currency))}
            </button>
          ) : (
            <span key={due.report.id} className="inline-flex items-center gap-1 font-medium tabular-nums text-highlight">
              <Wallet size={16} className="shrink-0" aria-hidden /> {t.money.toPay.dayChip(fmtDue(due.amount, due.currency))}
            </span>
          );
  const dateLine = (
    <>
      {d.n > 0 ? t.common.dates.dayN(d.n) : t.itinerary.day.departure} · {fmtDay(d.date)}
      {c.en && d.title && ` · ${c.en}`}
    </>
  );

  return (
    <div onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      {/* Back to the list (scrolled to this day) and the day before / after. Pinned under the app header, so
          they're always one tap away; once the title has scrolled off, the day's name shows in the middle. */}
      <div
        className={clsx(
          "@container sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] z-20 -mx-4 mb-4 flex items-center gap-2 bg-paper px-4 py-2 transition-[border-color] duration-(--motion-base) sm:-mx-6 sm:px-6 lg:top-[var(--dev-bar-h,0px)] lg:-mx-10 lg:px-10",
          "border-b",
          stuck ? "border-line" : "border-transparent",
        )}
      >
        <Back inPage state={{ day: d.date }} className="btn btn-secondary btn-sm min-h-11 shrink-0" labelClassName={clsx("@max-[17rem]:sr-only", stuck && "max-sm:sr-only")} />
        {/* Too narrow for its text size to show more than a letter or two (large text, roadmap D.18): left out; the title is above. */}
        <p className={clsx("min-w-0 flex-1 truncate text-sm font-semibold text-ink transition-opacity duration-(--motion-base) @max-[17rem]:invisible", stuck ? "opacity-100" : "opacity-0")} aria-hidden={!stuck}>
          <span className="font-normal text-ink-3">{fmtDate(d.date)} · </span>
          {title}
        </p>
        <DayNav prev={prev?.date} next={next?.date} compact={stuck} />
      </div>

      <div ref={headRef}>
      {hero ? (
        // A band, not a poster: at most 16 rem tall on a laptop, so the day's first stop is on the first screen (S-F18).
        // The photo fills the band behind the words; the band is the photo's height (half its width on a phone) and grows when the
        // words need more, as with large text (roadmap D.18), so the title is never cut.
        <header className="relative mb-4 flex min-h-[min(calc(50vw-1rem),16rem)] flex-col justify-end overflow-hidden rounded-2xl sm:min-h-56 lg:min-h-64">
          <Photo photo={hero} size="full" priority className="absolute inset-0 size-full" onUnavailable={() => setHeroGone(hero.file)} />
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent" aria-hidden />
          <div className="relative p-4 text-white [text-shadow:0_1px_3px_rgb(0_0_0/0.5)] sm:p-5 [overflow-wrap:anywhere]">
            <p className="text-xs font-medium text-white/90 sm:text-sm">
              {dateLine}
              {c.zh && <span lang={tripSettings().localScript?.lang} className="zh ml-1">{c.zh}</span>}
              <span className="text-white/80"> · {relDays(d.date, today)}</span>
            </p>
            <h1 className="mt-0.5 font-display text-2xl leading-tight font-medium text-balance sm:text-3xl">{title}</h1>
          </div>
          {dayBadge && <span className="absolute top-3 right-3">{dayBadge}</span>}
        </header>
      ) : (
        <PageHeader
          className="!mb-3"
          zh={c.zh}
          title={title}
          // The day's date line, whole: one line at the normal size, never cut short with large text (roadmap D.18).
          phoneLede="full"
          actions={dayBadge || undefined}
          lede={
            <span>
              {dateLine}
              <span className="text-ink-3"> · {relDays(d.date, today)}</span>
            </span>
          }
        />
      )}

      </div>

      {inPlace && d.summary && <p className="mb-3 max-w-[70ch] text-copy text-ink-2 [overflow-wrap:anywhere]">{d.summary}</p>}

      {clear ? (
        // What the day needs before its stops, a line each: where we sleep, the weather, who can't join, what is due at the door.
        <div className="divide-y divide-line border-y border-line empty:hidden">
          <SleepLine date={d.date} short />
          <WeatherRow date={d.date} fallback={d.day?.weather} />
          {hotelDue.length > 0 && <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1.5 py-1.5 text-sm">{hotelDue.map(dueLine)}</div>}
          <DayHours date={d.date} only={here && canEdit ? "hours" : undefined} className="py-1.5" />
        </div>
      ) : (
        <>
      <DayZoneLine date={d.date} city={city} />
      {/* Where we sleep, in words, on its own line (src/shared/nights.ts); then the weather. */}
      <SleepLine date={d.date} />
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-ink-2">
        <DayWeather date={d.date} fallback={d.day?.weather} />
        {/* Paid at check-in: the expected amount on its check-in day, in highlight (not spent yet); Paid from here too. */}
        {hotelDue.map(dueLine)}
      </div>
      {/* Unavailable hours (decided 2026-12-09): a small button to add some on this day, and the day's hours as slim chips. Nothing on a trip without them. */}
      <DayHours date={d.date} className="mt-2" />
        </>
      )}

      <OpenChanges targetId={d.date} className="mt-4" />

      <section className="mt-6">
        <SectionTitle
          aside={
            <span className="flex items-center gap-1">
              {canEdit ? (
                <button
                  type="button"
                  onClick={() => {
                    if (!editing) track("day.edit_open");
                    hold();
                    setEditing((x) => !x);
                  }}
                  aria-pressed={editing}
                  className={clsx("btn btn-sm min-h-11", editing ? "btn-primary" : clear ? "btn-secondary" : "btn-ghost")}
                >
                  {editing ? <Check size={14} aria-hidden /> : <PencilLine size={14} aria-hidden />} {editing ? t.itinerary.edits.done : t.itinerary.edits.start}
                </button>
              ) : (
                // Days further out (and past ones): their changes go to the group, so this is the one button.
                suggest()
              )}
            </span>
          }
        >
          {t.itinerary.day.stops}
          {clear && <DayZoneLine short date={d.date} city={city} className="ml-2 font-sans text-meta font-normal text-ink-3" />}
        </SectionTitle>
        {order && reordered && (
          <div className="mb-4 flex items-start gap-3 rounded-xl border border-line bg-sunken/60 px-3.5 py-3 text-sm">
            <ArrowDownUp size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink">{t.itinerary.day.reorder.changedBy(order.set_by)}</p>
              <p className="mt-0.5 text-ink-2">{assistantRuns(people.state?.triage) === "woken" ? t.itinerary.day.reorder.changedBody : t.itinerary.day.reorder.changedBodyLater}</p>
              {canReorder && (
                <button type="button" onClick={() => void people.setStopOrder(date, null, { toast: t.people.done.orderReset }).catch(() => {})} className="btn btn-secondary btn-sm mt-2.5">
                  <Undo2 size={14} aria-hidden /> {t.itinerary.day.reorder.reset}
                </button>
              )}
            </div>
          </div>
        )}
        {here && arranging && (
          <div className="mb-3 space-y-3">
            <p className="text-sm text-ink-2">{canReorder ? t.itinerary.inPlace.hint : t.itinerary.inPlace.hintNoDrag}</p>
            <button type="button" onClick={() => setWords(true)} className="card press group flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left hover:border-line-strong">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="sr-only">{t.itinerary.inPlace.edit} {t.itinerary.inPlace.dayWords}: </span>
                <span className="block text-sm font-semibold text-ink">{title}</span>
                <span className={clsx("line-clamp-1 text-xs", d.summary ? "text-ink-2" : "font-medium text-accent")}>{d.summary ?? t.itinerary.inPlace.addSummary}</span>
              </span>
              <PencilLine size={14} className="shrink-0 text-ink-3 group-hover:text-ink" aria-hidden />
            </button>
          </div>
        )}
        {words && <DayWordsDialog date={d.date} title={d.title ?? ""} summary={d.summary ?? ""} onClose={() => setWords(false)} />}
        {!here && editing && canEdit && (
          <div className="mb-3 space-y-1">
            <p className="text-sm text-ink-2">
              {t.itinerary.edits.hint} {canReorder && t.itinerary.edits.dragHint}
            </p>
            {needsReview(d.date, today) && <p className="text-sm text-ink-2">{t.itinerary.edits.farAheadNote}</p>}
            {/* One "Edit day" on the page (S-F19): the plan editor's form for this day is a way on from edit mode, not a second Edit. */}
            {/* "Something bigger?" then a bordered Suggest: after a sentence, a ghost button would read as more of it. */}
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="text-sm text-ink-2">{t.itinerary.edits.biggerChange}</span>
              {suggest("min-h-11")}
              <EditPlanLink to={editHref("days", d.date)} name={title} label={t.itinerary.edits.openInEditor(t.shell.nav.editplan.label)} className="btn btn-ghost btn-sm min-h-11" />
            </div>
          </div>
        )}
        {/* Edit day: drag handles (a split day can't be dragged), "Change…" on every stop and a "+" between stops. */}
        {arranging && (here ? views.length > 0 : canReorder) ? (
          <>
            {here ? (
              <ReorderList views={live} onMove={canReorder ? moveStop : undefined} edit={(v, row) => <StopChangeMenu view={v} date={d.date} row={row} />} />
            ) : (
              <ReorderList views={live} onMove={moveStop} actions={(v) => <StopChangeMenu view={v} date={d.date} />} onAdd={openAdd} />
            )}
            {views.length > live.length && (
              <div className="mt-4">
                <p className="mb-1.5 text-xs font-semibold text-ink-3">{t.itinerary.day.reorder.ghosts}</p>
                <ul className="space-y-1.5">
                  {views
                    .filter((v) => isGhost(v))
                    .map((v) => (
                      <li key={v.key} className="card flex items-center justify-between gap-2 px-3 py-1.5">
                        <span className="min-w-0 text-sm text-ink-3 line-through">{v.name}</span>
                        <PutBack view={v} date={d.date} />
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </>
        ) : views.length > 0 ? (
          <StopTimeline
            stops={views}
            selected={openStop ?? (selected?.startsWith("stop-") ? Number(selected.slice(5)) : null)}
            onOpen={setOpenStop}
            onOpenPlace={(k, i) => setPlaceOpen({ k, i })}
            actions={(v) =>
              // Nothing under a stop while the day is read: a stop taken off is put back from its sheet or in Edit day.
              here ? null : editing && canEdit ? (
                <span className="flex flex-wrap items-center gap-2">
                  <StopChangeMenu view={v} date={d.date} />
                  <PutBack view={v} date={d.date} />
                  {!isGhost(v) && <AddHereButton onClick={() => openAdd(live.indexOf(v))} className="basis-full" />}
                </span>
              ) : isGhost(v) ? (
                <PutBack view={v} date={d.date} />
              ) : null
            }
            marks={marks}
            quickMark={!editing && date <= today}
          />
        ) : (
          <EmptyState compact title={t.itinerary.day.noStops} body={t.itinerary.day.noStopsBody} />
        )}
        {here && arranging && (
          <div className="mt-2">
            <QuickAddStop key={d.date} date={d.date} time={lastTime} onList={() => openAdd(live.length - 1)} />
            <p className="mt-3 text-meta text-ink-3">
              {d.date < today ? t.itinerary.inPlace.footPast : t.itinerary.inPlace.foot} {needsReview(d.date, today) && t.itinerary.edits.farAheadNote}
            </p>
            <div className={clsx("flex flex-wrap items-center", clear ? "mt-3 gap-2" : "-ml-2 gap-x-1")}>
              <DayHistory key={d.date} date={d.date} nameOf={(k) => views.find((v) => v.key === k)?.name} plannedOf={(k) => plannedTitle(views.find((v) => v.key === k)?.plan)} />
              {suggest("min-h-11")}
              {clear && <DayHours date={d.date} only="add" />}
              {d.day && (
                <Link to={editHref("days", d.date)} className="btn btn-ghost btn-sm min-h-11">
                  {t.itinerary.inPlace.details}
                </Link>
              )}
            </div>
            {/* The top one is off the screen on a long day. */}
            <button type="button" onClick={() => {
                hold();
                setEditing(false);
              }} className="btn btn-secondary mt-3 min-h-11 w-full sm:w-auto">
              <Check size={14} aria-hidden /> {t.itinerary.edits.done}
            </button>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-12 empty:hidden">
          {!here && editing && canEdit && (
            <button type="button" onClick={() => openAdd(live.length - 1)} className="btn btn-secondary btn-sm min-h-11">
              <Plus size={14} aria-hidden className="text-accent" /> {t.itinerary.edits.add}
            </button>
          )}
          {city && !clear && !(here && arranging) && (
            <Link to={`/experiences?city=${city}`} className="btn btn-ghost btn-sm">
              <Compass size={14} aria-hidden /> {t.itinerary.day.ideasIn(c.en)}
            </Link>
          )}
        </div>
      </section>

      <DayEditNote date={d.date} className="mt-2 pl-12" />
      {adding && <AddStopDialog open onClose={() => setAdding(null)} date={d.date} city={city} groups={groups} at={adding} blocks={dayBlocks} onChangeTime={setRetiming} />}
      {retiming && <RetimeStop stop={retiming} date={d.date} onClose={() => setRetiming(null)} />}

      <StopSheet views={views} index={openStop} onIndex={setOpenStop} date={d.date} city={city} today={today} />
      {placeViews.length > 0 && <StopSheet views={placeViews} index={placeOpen?.i ?? null} onIndex={(i) => setPlaceOpen((o) => (o && i != null ? { ...o, i } : null))} date={d.date} city={city} today={today} />}

      {/* The rest of the day in one list, each closed until asked for. */}
      <div className={clsx("mt-8 empty:hidden", clear ? "card divide-y divide-line overflow-hidden" : "space-y-3")}>
        {pins.length > 0 && (
          <Disclosure title={t.itinerary.showMap} variant={fold}>
            <TripMap
              pins={pins}
              lines={lines}
              selectedId={selected}
              onSelect={setSelected}
              ariaLabel={t.itinerary.day.mapLabel(fmtDay(d.date))}
              className="h-64 sm:h-80"
              maxZoom={15}
              fit="local"
            />
            <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              {unplotted.length > 0 ? <p className="min-w-0 text-meta text-ink-3">{t.map.notOnMap(unplotted.map((u) => `${u.n}. ${u.name}`).join(" · "))}</p> : <span />}
              <Link to={`/map?date=${d.date}`} className="btn btn-ghost btn-sm -mr-2 shrink-0">
                <MapIcon size={14} aria-hidden /> {t.map.day.openInMap}
              </Link>
            </div>
          </Disclosure>
        )}
        {otherBook.length > 0 && (
          <Disclosure title={t.itinerary.day.alsoToBook} count={otherBook.length} variant={fold} defaultOpen>
            <BookAhead items={otherBook} today={today} />
          </Disclosure>
        )}
        {otherLegs.length > 0 && (
          <Disclosure title={stopRefs.size ? t.itinerary.day.moreTravel : t.itinerary.day.gettingAround} count={otherLegs.length} variant={fold}>
            <div className="grid gap-3 md:grid-cols-2">
              {otherLegs.map((l) => (
                <LegCard key={l.id} leg={l} today={today} />
              ))}
            </div>
          </Disclosure>
        )}
        {(prose.intro || notes.length > 0) && (
          <Disclosure title={t.itinerary.day.notesAndTips} variant={fold}>
            <div className="space-y-5">
              {prose.intro && <DocContent html={prose.intro} />}
              {notes.map((s) => (
                <section key={s.id} id={`plan-${s.id}`}>
                  <h3 className="mb-1.5 text-sm font-semibold text-ink">{s.title}</h3>
                  <DocContent html={s.html} />
                </section>
              ))}
            </div>
          </Disclosure>
        )}
        {clear && city && (
          <Link to={`/experiences?city=${city}`} className="flex min-h-11 items-center gap-2 px-4 text-sm font-medium text-ink-2 hover:text-ink">
            <Compass size={16} className="shrink-0 text-ink-3" aria-hidden />
            <span className="min-w-0 flex-1">{t.itinerary.day.ideasIn(c.en)}</span>
            <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
          </Link>
        )}
      </div>

      {next && (
        <Link
          to={`/itinerary/${next.date}`}
          className={clsx("press card group flex items-center gap-3 transition-[border-color] duration-(--motion-fast) hover:border-line-strong", clear ? "mt-3 px-4 py-3" : "mt-8 p-4")}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-ink-3">
              {t.itinerary.day.upNext} · {fmtDay(next.date)}
            </span>
            <span className="mt-0.5 block font-semibold text-ink">{next.title ?? t.itinerary.toBePlanned}</span>
            {!clear && next.day?.summary && <span className="mt-0.5 block text-sm text-ink-2">{next.day.summary}</span>}
          </span>
          <ChevronRight size={18} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
        </Link>
      )}

      <DayPosts date={d.date} />

      <section className="mt-10">
        <SectionTitle>{t.itinerary.day.comments}</SectionTitle>
        <CommentThread targetId={d.date} />
      </section>
    </div>
  );
}

/** ‹ 9 Nov · 11 Nov ›. `compact` (the bar is pinned): arrows only on phones, so the day's title fits beside them. */
/** The day before and after. Their dates step aside (icons stay, named by their labels) when stuck, or when the bar is too narrow for
 * its text size (under 17rem: a phone with large text, roadmap D.18). */
function DayNav({ prev, next, compact = false }: { prev?: string; next?: string; compact?: boolean }) {
  return (
    <nav className="flex shrink-0 items-center gap-2" aria-label={t.itinerary.day.dayNav}>
      {prev ? (
        <Link to={`/itinerary/${prev}`} className={clsx("btn btn-secondary btn-sm min-h-11 min-w-11 justify-center @max-[17rem]:px-0", compact && "max-sm:px-0")} aria-label={t.itinerary.day.prevDay(fmtDay(prev))} title={t.itinerary.day.prevDay(fmtDay(prev))} {...iconOnly("previous")}>
          <ChevronLeft size={16} className="shrink-0" />
          <span className={clsx("truncate sm:hidden @max-[17rem]:hidden", compact && "hidden")}>{fmtDate(prev)}</span>
          <span className="hidden truncate sm:inline @max-[17rem]:hidden">{fmtDay(prev)}</span>
        </Link>
      ) : null}
      {next && (
        <Link to={`/itinerary/${next}`} className={clsx("btn btn-secondary btn-sm min-h-11 min-w-11 justify-center @max-[17rem]:px-0", compact && "max-sm:px-0")} aria-label={t.itinerary.day.nextDay(fmtDay(next))} title={t.itinerary.day.nextDay(fmtDay(next))} {...iconOnly("next")}>
          <span className={clsx("truncate sm:hidden @max-[17rem]:hidden", compact && "hidden")}>{fmtDate(next)}</span>
          <span className="hidden truncate sm:inline @max-[17rem]:hidden">{fmtDay(next)}</span>
          <ChevronRight size={16} className="shrink-0" />
        </Link>
      )}
    </nav>
  );
}

function BookAhead({ items, today }: { items: BookItem[]; today: string }) {
  const people = usePeople();
  const [target, setTarget] = useState<BookItem | null>(null);
  const road = useOnTheRoad();
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((b) => {
          const overdue = b.book_by && b.book_by < today;
          const opensLater = b.booking_opens && b.booking_opens > today;
          return (
            <li key={b.id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <Link to={itemHref(b.kind, b.id)} className="hit -my-1 inline-block py-1 font-medium hover:underline">
                  {b.name_en}
                </Link>
                <p className="mt-0.5 text-xs text-ink-3">
                  {opensLater ? (
                    <span className="text-ink-2">{t.itinerary.day.opens(fmtDate(b.booking_opens), relDays(b.booking_opens!, today))}</span>
                  ) : road ? (
                    <span>{t.itinerary.day.notBooked}</span>
                  ) : b.book_by ? (
                    <span className={overdue ? "font-medium text-accent" : "text-ink-2"}>
                      {t.itinerary.day.bookBy(fmtDate(b.book_by), relDays(b.book_by, today))}
                    </span>
                  ) : (
                    <span>{b.kind === "restaurant" ? t.itinerary.day.reservation : t.itinerary.day.tickets}</span>
                  )}
                  {b.provider && ` · ${b.provider}`}
                </p>
              </div>
              <button className="btn btn-secondary btn-sm shrink-0" disabled={people.readOnly || !people.online} onClick={() => setTarget(b)}>
                <Check size={14} /> {t.common.act.booked}
              </button>
            </li>
          );
        })}
      </ul>
      <BookingReportDialog open={!!target} onClose={() => setTarget(null)} targetId={target?.id ?? ""} itemName={target?.name_en ?? ""} defaultProvider={target?.provider} />
    </>
  );
}
