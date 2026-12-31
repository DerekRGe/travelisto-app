import { useOnTheRoad } from "@/lib/on-the-road";
import { CalendarClock, CalendarDays, ChevronRight, List } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { BookingReportDialog } from "@/components/BookingReportDialog";
import { BookedListRow, bookingTitle, cityLabel, RowGroup, ToBookRow } from "@/components/bookings/BookingRows";
import { BookingSheet, type SheetTarget } from "@/components/bookings/BookingSheet";
import { RefundDialog } from "@/components/bookings/RefundDialog";
import { totalDue } from "@/components/bookings/ToPay";
import { useToPay } from "@/lib/to-pay";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { PrivatePlanNotice } from "@/components/PrivatePlanNotice";
import { SkeletonList } from "@/components/Skeleton";
import { Chip } from "@/components/ui/Chip";
import { Segmented } from "@/components/ui/Segmented";
import { bookingAct, isNow, ownDay, useBeforeTrip, type ToBook } from "@/lib/before-trip";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { StatusTabs, type TabDef } from "@/components/StatusTabs";
import { bookedRows, cancellationsEnding, type BookedRow } from "@/components/collab/bookings";
import { cutoffTime, fmtCutoff } from "@/lib/deadline";
import { cancelDeadline } from "@/shared/deadline";
import { mayChangeBooking, partiesOf } from "@/lib/booked";
import { underway, usePhase } from "@/lib/phase";
import { useContent, usePage } from "@/lib/content";
import { fmtDay, relDays } from "@/lib/dates";
import { useCities, useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { useToday } from "@/lib/trip";
import { DueCalendar, dueDates } from "@/components/DueCalendar";
import { ForwardedEmailList, ForwardStrip, useForwardedEmails } from "@/components/collab/ForwardedEmails";
import { t } from "@/i18n";
import { refundablePayments, fmtLocal, fmtPaid, paymentsByPerson, refundLine } from "@/lib/spend";
import type { CanonicalPayment } from "@/shared/payments";
import { BookingWaits } from "@/components/bookings/BookingWaits";
import type { BookingReport, ExpenseCurrency } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";

type Tab = "tobook" | "booked" | "emails";
/** Free-cancellation deadlines this close get a banner at the top. */
const CANCEL_WARN_DAYS = 7;

/**
 * One job: what to book next, and where the bookings are. Tabs (To book · Booked · Emails) so only one
 * list shows at a time; every item is a two-line row and its details (countdown, "I booked this",
 * confirmation, cancellation terms, tickets) open in a sheet. On top: the address to forward a
 * confirmation to, then free cancellations ending soon. Maybes (shortlisted) join their city's list
 * only when "Show maybes" is on.
 */
export default function BookingsPage() {
  const people = usePeople();
  const { data, status, reload, private: priv } = useContent();
  const today = useToday();
  const { page } = usePage("bookings");
  const reports = people.state?.bookings ?? [];
  const [dlg, setDlg] = useState<{ id: string; name: string; edit?: BookingReport } | null>(null);
  const [view, setView] = useView();
  const forward = useForwardedEmails();
  const phase = usePhase();
  const [urlTab, setTab] = useTab();
  // The Emails tab exists once forwarding is set up (never for family members).
  const tab: Tab = urlTab === "emails" && !forward.enabled ? (underway(phase.mode) ? "booked" : "tobook") : urlTab;
  const [showMaybes, setShowMaybes] = useShowMaybes();
  const [sheet, setSheet] = useState<{ ids: string[]; index: number; mode: Tab } | null>(null);
  const [params, setParams] = useSearchParams();
  const b = t.money.bookings;
  // The one list of what is left (lib/before-trip.ts): everyone's to book, and my own rows ("Mine").
  const left = useBeforeTrip();
  const todoAll = left.toBook;

  const parties = people.state?.booking_parties;
  const booked = useMemo(() => bookedRows(data, reports, partiesOf(parties)), [data, reports, parties]);
  // "Mine": the bookings on my "Before we go" list (the ones I took, nobody's, and the flights I still have to book myself).
  const [mineOnly, setMineOnly] = useMine();
  const myIds = useMemo(() => new Set(left.rows.filter((r) => r.kind === "booking").map((r) => r.id)), [left.rows]);
  const keep = (tb: ToBook) => !mineOnly || myIds.has(tb.entry.id);
  const road = useOnTheRoad();
  const allTodo = useMemo(() => todoAll.filter((tb) => !tb.maybe && (!mineOnly || myIds.has(tb.entry.id))), [todoAll, mineOnly, myIds]);
  // On the trip, what was for a day that has gone is folded away: there is nothing left to book for it.
  const gone = useMemo(() => (road ? allTodo.filter((tb) => (ownDay(bookingAct(tb, today))?.date ?? today) < today) : []), [road, allTodo, today]);
  const todo = useMemo(() => (gone.length ? allTodo.filter((tb) => !gone.includes(tb)) : allTodo), [allTodo, gone]);
  const maybes = useMemo(() => todoAll.filter((tb) => tb.maybe && !mineOnly), [todoAll, mineOnly]);
  const dated = useMemo(() => dueDates(todoAll.filter((tb) => !tb.maybe), today).filter((i) => !road || !i.overdue), [todoAll, today, road]);
  const todoById = useMemo(() => new Map(todoAll.map((tb) => [tb.entry.id, tb])), [todoAll]);
  const bookedById = useMemo(() => new Map(booked.map((r) => [r.targetId, r])), [booked]);
  // Booked by their own day (no book-by or on-sale date): listed under the calendar.
  // On the trip, one whose book-by date has gone too: the calendar no longer marks it (`dated`), and it can still be booked.
  const undatedTodo = todo.filter((tb) => tb.dueKind === "date" || !tb.due || (road && tb.dueKind === "deadline" && tb.due < today));
  const cities = useCities();
  // List view: "Do now" (overdue or on sale now) on top, then one group per city in trip order
  // (by the city's first day), each sorted by when to book. Rows keep their countdown colour.
  // Maybes (when shown) go after their city's chosen rows and never into "Do now".
  const doNow = road ? [] : todo.filter((tb) => isNow(tb, today));
  const byCity = useMemo(() => {
    const m = new Map<string, { slug?: string; first: string; items: ToBook[] }>();
    for (const tb of showMaybes ? [...todo, ...maybes] : todo) {
      if (!road && !tb.maybe && isNow(tb, today)) continue;
      const slug = tb.entry.city;
      const g = m.get(slug ?? "") ?? { slug, first: "9999", items: [] };
      const it = tb.entry.item as { date?: string; check_in?: string };
      const day = it.date ?? it.check_in;
      if (day && day < g.first) g.first = day;
      g.items.push(tb);
      m.set(slug ?? "", g);
    }
    return [...m.values()].sort((a, z) => (!a.slug ? 1 : !z.slug ? -1 : a.first.localeCompare(z.first)));
  }, [todo, maybes, showMaybes, today, road]);
  // Free cancellations still open that end within the warning window, earliest first.
  // An exact cutoff (18:00 trip time) drops out the moment it passes; a date-only one at the end of that day.
  // `now` ticks every minute so a cutoff passing while the page is open is picked up.
  const now = useMinuteNow();
  const ending = useMemo(() => cancellationsEnding(booked, now, CANCEL_WARN_DAYS), [booked, now]);

  // Booked, under one heading per day (the trip's order), so a day's flights read together.
  const bookedDays = useMemo(() => {
    const out: { when?: string; rows: BookedRow[] }[] = [];
    for (const r of booked) {
      const last = out[out.length - 1];
      if (last && last.when === r.when) last.rows.push(r);
      else out.push({ when: r.when, rows: [r] });
    }
    return out;
  }, [booked]);

  // ?open=<id> (links from the day page and the transport cards) opens that booking's sheet once.
  const openId = params.get("open");
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the lists are ready for that id
  useEffect(() => {
    if (!openId || !data) return;
    const bi = booked.findIndex((r) => r.targetId === openId);
    const ti = todoAll.findIndex((x) => x.entry.id === openId);
    if (bi >= 0) {
      setSheet({ mode: "booked", ids: booked.map((x) => x.targetId), index: bi });
    } else if (ti >= 0) {
      setSheet({ mode: "tobook", ids: todoAll.map((x) => x.entry.id), index: ti });
    }
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete("open");
        if (bi >= 0) n.set("tab", "booked");
        else if (ti >= 0 && n.get("tab") !== "tobook") n.set("tab", "tobook");
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  }, [openId, !!data]);

  // The open sheet steps through the list it was opened from; it closes once its item moves (e.g. just booked).
  const current: SheetTarget | null = (() => {
    if (!sheet) return null;
    const id = sheet.ids[sheet.index];
    if (sheet.mode === "tobook") {
      const item = todoById.get(id);
      return item ? { mode: "tobook", item } : null;
    }
    const row = bookedById.get(id);
    return row ? { mode: "booked", row } : null;
  })();
  const openToBook = (list: ToBook[], i: number) => setSheet({ mode: "tobook", ids: list.map((x) => x.entry.id), index: i });
  const openBooked = (list: BookedRow[], i: number) => setSheet({ mode: "booked", ids: list.map((x) => x.targetId), index: i });
  const selectedId = sheet ? sheet.ids[sheet.index] : undefined;

  const toBookRows = (items: ToBook[], title?: string, opts: { tone?: string; flush?: boolean; className?: string; showCity?: boolean } = {}) =>
    items.length > 0 && (
      <RowGroup title={title} count={title ? items.filter((x) => !x.maybe).length || undefined : undefined} tone={opts.tone} flush={opts.flush} className={opts.className}>
        {items.map((tb, i) => (
          <li key={tb.entry.id}>
            <ToBookRow item={tb} today={today} showCity={opts.showCity} selected={selectedId === tb.entry.id} onOpen={() => openToBook(items, i)} onBook={() => setDlg({ id: tb.entry.id, name: bookingTitle(tb.entry) })} />
          </li>
        ))}
      </RowGroup>
    );

  const tabs: TabDef<Tab>[] = [
    { id: "tobook", label: b.toBook },
    { id: "booked", label: b.booked },
    ...(forward.enabled ? [{ id: "emails" as const, label: b.emails }] : []),
  ];
  const emailCount = forward.pending.length || forward.emails.length;
  const listed = todo.length + (showMaybes ? maybes.length : 0);
  const first = ending[0];
  const firstDeadline = cancelDeadline(first?.cancel, now);

  return (
    <FeatureScaffold group="bookings" about={b.lede}>
      {!data && status === "error" ? (
        <LoadError onRetry={reload} />
      ) : !data || priv.status === "loading" ? (
        // Prices come with the travelers' part of the plan; wait for it rather than show them blank.
        <SkeletonList rows={3} rowClassName="h-20" />
      ) : (
        <>
          <PrivatePlanNotice priv={priv} className="mb-4" />
          <ForwardStrip className="mb-4" onShowEmails={tab === "emails" ? undefined : () => setTab("emails")} />
          {first && firstDeadline && (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                setTab("booked");
                openBooked(booked, booked.indexOf(first));
              }}
              className="press mb-4 flex min-h-12 w-full items-center gap-3 rounded-2xl bg-highlight-soft px-4 py-3 text-left text-sm"
            >
              <CalendarClock size={18} className="shrink-0 text-highlight" aria-hidden />
              <span className="min-w-0 flex-1 text-ink">
                <span className="font-semibold">
                  {b.cancelEnds(
                    firstDeadline.daysLeft === 0
                      ? [relDays(today, today), cutoffTime(firstDeadline)].filter(Boolean).join(", ")
                      : `${relDays(firstDeadline.tripDate, today)} (${fmtCutoff(firstDeadline)})`,
                  )}
                </span>{" "}
                {first.entry?.name_en ?? b.aBooking}
                {ending.length > 1 && <span className="text-ink-2"> {b.andMore(ending.length - 1)}</span>}
              </span>
              <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
            </button>
          )}

          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <StatusTabs
              tabs={tabs}
              value={tab}
              onChange={setTab}
              counts={{ tobook: todo.length, booked: booked.length, emails: emailCount }}
              hideEmpty={false}
              label={b.tabs}
              fill
              className="w-full sm:w-auto"
            />
            {tab === "tobook" && (todo.length > 0 || maybes.length > 0 || mineOnly || myIds.size > 0) && (
              // The second (and last) control row: filters on the left, List / Calendar on the right.
              <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                {people.isTraveler && (
                  <Chip pressed={mineOnly} count={myIds.size - gone.filter((tb) => myIds.has(tb.entry.id)).length} onClick={() => setMineOnly(!mineOnly)}>
                    {b.mine}
                  </Chip>
                )}
                {maybes.length > 0 && (
                  <Chip pressed={showMaybes} count={maybes.length} onClick={() => setShowMaybes(!showMaybes)}>
                    {b.maybes}
                  </Chip>
                )}
                {listed > 0 && <ViewToggle value={view} onChange={setView} className="ml-auto" />}
              </div>
            )}
          </div>

          {tab === "emails" ? (
            <ForwardedEmailList />
          ) : tab === "tobook" ? (
            <>
              {listed === 0 ? (
                <EmptyState compact title={b.nothingWaiting} body={b.nothingWaitingBody} />
              ) : view === "calendar" ? (
                <>
                  <div className="card p-4 sm:p-5">
                    <DueCalendar
                      heading="h2"
                      items={dated}
                      today={today}
                      split
                      renderList={(items) => {
                        // one row per item, even when it has both an "opens" and a "book by" date
                        const rows = [...new Set(items.map((i) => i.targetId))].map((id) => todoById.get(id)).filter((tb): tb is ToBook => !!tb && !tb.maybe && keep(tb));
                        return rows.length ? toBookRows(rows, undefined, { flush: true }) : null;
                      }}
                    />
                  </div>
                  {toBookRows(showMaybes ? [...undatedTodo, ...maybes] : undatedTodo, road ? undefined : b.noDeadline, { className: "mt-6" })}
                </>
              ) : (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
                  {toBookRows(doNow, b.doNow, { tone: "text-ink" })}
                  {byCity.map((g) => (
                    <Fragment key={g.slug ?? "other"}>{toBookRows(g.items, g.slug ? cityLabel(cities, g.slug)! : b.otherPlaces, { showCity: false })}</Fragment>
                  ))}
                </div>
              )}
              {gone.length > 0 && (
                <Disclosure title={b.dayGone} count={gone.length} className="mt-6">
                  {toBookRows(gone)}
                </Disclosure>
              )}
            </>
          ) : booked.length === 0 ? (
            <EmptyState compact title={b.nothingBooked} body={b.nothingBookedBody} />
          ) : (
            <>
              <PaidSoFar />
              <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
                {bookedDays.map((d) => (
                  <RowGroup key={d.when ?? "none"} title={d.when ? fmtDay(d.when) : b.noDate}>
                    {d.rows.map((r) => (
                      <li key={r.targetId}>
                        <BookedListRow row={r} today={today} selected={selectedId === r.targetId} onOpen={() => openBooked(booked, booked.indexOf(r))} />
                      </li>
                    ))}
                  </RowGroup>
                ))}
              </div>
              {page?.html && (
                <Disclosure title={b.fullLog} className="mt-4">
                  <DocContent html={page.html} tasks={false} className="prose-sm" />
                </Disclosure>
              )}
            </>
          )}
        </>
      )}
      {tab === "booked" && <BookingWaits />}
      {tab === "booked" && (people.state?.closed_bookings?.length ?? 0) > 0 && <ClosedBookings />}
      {sheet && current && (
        <BookingSheet
          target={current}
          today={today}
          open
          onClose={() => setSheet(null)}
          readOnly={people.readOnly || !people.online}
          onBook={(id, name) => setDlg({ id, name })}
          onEdit={(r, name) => setDlg({ id: r.target_id, name, edit: r })}
          canEdit={(r) => mayChangeBooking(r, { id: people.myId, name: people.myName })}
          nav={{
            index: sheet.index,
            total: sheet.ids.length,
            onPrev: sheet.index > 0 ? () => setSheet({ ...sheet, index: sheet.index - 1 }) : undefined,
            onNext: sheet.index < sheet.ids.length - 1 ? () => setSheet({ ...sheet, index: sheet.index + 1 }) : undefined,
          }}
        />
      )}
      {dlg && <BookingReportDialog open onClose={() => setDlg(null)} targetId={dlg.id} itemName={dlg.name} editing={dlg.edit} />}
    </FeatureScaffold>
  );
}

/** The time now, updated every minute. */
function useMinuteNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(i);
  }, []);
  return now;
}

/** ?mine=1: only the items I said I'd book. */
function useMine(): [boolean, (on: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const on = params.get("mine") === "1";
  const set = (next: boolean) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (next) n.set("mine", "1");
        else n.delete("mine");
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  return [on, set];
}

/** ?tab=tobook, ?tab=booked or ?tab=emails. To book is the default while planning; Booked once the trip is under way. */
function useTab(): [Tab, (t: Tab) => void] {
  const [params, setParams] = useSearchParams();
  const fallback: Tab = underway(usePhase().mode) ? "booked" : "tobook";
  const p = params.get("tab");
  const tab: Tab = p === "tobook" || p === "booked" || p === "emails" ? p : fallback;
  const set = (next: Tab) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (next === fallback) n.delete("tab");
        else n.set("tab", next);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  return [tab, set];
}

type View = "calendar" | "list";
const VIEW_KEY = `${tripSettings().storagePrefix}:bookings-view2`;

/** List is the default (grouped by when to act; lighter on a phone); the choice is remembered on this device. */
function useView(): [View, (v: View) => void] {
  const [v, setV] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === "calendar" ? "calendar" : "list";
    } catch {
      return "list";
    }
  });
  const set = (next: View) => {
    setV(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* private mode: just don't remember */
    }
  };
  return [v, set];
}

const MAYBES_KEY = `${tripSettings().storagePrefix}:bookings-maybes`;

/** "Show maybes" is off by default; the choice is remembered on this device. */
function useShowMaybes(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MAYBES_KEY) === "1";
    } catch {
      return false;
    }
  });
  const set = (next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(MAYBES_KEY, next ? "1" : "0");
    } catch {
      /* private mode: just don't remember */
    }
  };
  return [on, set];
}

/** List / Calendar, each an icon with its word (the same switch as List / Map on the explore pages). */
function ViewToggle({ value, onChange, className }: { value: View; onChange: (v: View) => void; className?: string }) {
  return (
    <Segmented
      label={t.money.bookings.view}
      value={value}
      onChange={onChange}
      className={className}
      options={[
        { id: "list", label: t.money.bookings.list, icon: <List size={16} aria-hidden /> },
        { id: "calendar", label: t.money.bookings.calendar, icon: <CalendarDays size={16} aria-hidden /> },
      ]}
    />
  );
}

/**
 * "€3,936 paid · €1,786.20 still to pay": what's really been paid (refunds back taken off), and what's expected on
 * bookings paid later. Each of those shows its own amount on its row and sheet, so there's no list here.
 */
function PaidSoFar() {
  const people = usePeople();
  const { data } = useContent();
  const reports = [...(people.state?.bookings ?? []), ...(people.state?.closed_bookings ?? [])];
  const paid = paymentsByPerson(reports, people.state?.refunds, (id) => data?.transport.find((l) => l.id === id))
    .reduce((a, p) => a + (p.net_local ?? 0), 0);
  const due = useToPay();
  if (!paid && !due.length) return null;
  return (
    <p className="mb-4 text-sm font-medium text-ink">
      {t.money.toPay.paidSoFar(fmtLocal(paid))}
      {due.length > 0 && <span className="text-highlight"> · {t.money.toPay.balance(totalDue(due))}</span>}
    </p>
  );
}

/** Cancelled and replaced bookings someone paid for: tap one to record a refund. */
function ClosedBookings() {
  const people = usePeople();
  const index = useItemIndex();
  const m = t.money.bookings.refund;
  const [refunding, setRefunding] = useState<{ payment: CanonicalPayment; name: string; opener: HTMLElement } | null>(null);
  const rows = refundablePayments([...(people.state?.bookings ?? []), ...(people.state?.closed_bookings ?? [])], index, people.roster, people.state?.refunds).map((payment) => ({
    payment,
    name: index.get(payment.target_id)?.name_en ?? payment.reports[0].provider ?? payment.target_id,
    line: payment.status === "active" && payment.received_local === 0 && payment.pending_local === 0 ? m.activePaid : refundLine(payment),
  }));
  if (!rows.length) return null;
  return (
    <>
      <RowGroup title={m.paymentsList} className="mt-6">
        {rows.map(({ payment, name, line }) => (
          <li key={payment.id}>
            <button type="button" onClick={(e) => setRefunding({ payment, name, opener: e.currentTarget })} className="press flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-sunken">
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-copy text-ink">{name}</span>
                <span className="block text-xs text-ink-3">{line}</span>
              </span>
              <span className="shrink-0 tabular-nums text-ink-2">{fmtPaid(payment.amount as number, (payment.currency ?? tripSettings().money.localCurrency) as ExpenseCurrency)}</span>
            </button>
          </li>
        ))}
      </RowGroup>
      {refunding && <RefundDialog open payment={refunding.payment} name={refunding.name} opener={refunding.opener} onClose={() => setRefunding(null)} />}
    </>
  );
}
