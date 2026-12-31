/**
 * /spend: what the trip cost and who owes whom, read like a statement (D.9).
 *
 *   phone                      laptop (two columns)
 *   statement                  statement: one sentence (what I owe or am owed), then the figures as a table
 *   Settle up                  Cost by day  | Settle up (stays in view)
 *   Cost by day                All spends   |
 *   All spends
 *
 * Settle up: one line per payment still to make, yours first with Mark as paid under it (Undo in the
 * toast), and "How this is worked out" (paid, cost, balance per person) one tap away.
 * Cost by day: a column per trip day in four bands (flights, trains, hotel, everything day to day:
 * lib/spend SPEND_BANDS), with every category as a labelled row under it, for the trip or the picked
 * day; tapping rows filters. Each cost sits on the day it was FOR
 * (lib/spend costDays): a hotel spread over its nights, a flight or train on the day of travel, a
 * typed-in spend on its date. Filters, kept in the URL so Back finds the page as it was left:
 * whose costs (?who=, everyone or one person's part of each cost), categories (?cat=, the rows)
 * and a tapped day (?day=). They drive the chart, its total and the list under it; totals on top
 * and Settle up never change with them.
 * All spends: by day, newest first, the first ten or so with "Show all". With a day picked it lists
 * what that day cost, a hotel as that night's part.
 *
 * Every booking payment (lib/spend.ts bookingPayments) is in the totals, each person's spending and the list,
 * including one that only covers the person who paid (their own flight, ticket or room): it counts toward
 * their spending but nets to zero in their balance, so it never makes a transfer in Settle up. Tapping one
 * opens it on the Bookings page. "Everyone's spending" is all of it, shared and personal.
 * On top: "Did you pay for …?" prompts (lib/spend-prompts.ts) when someone recorded their part of an item
 * and I haven't recorded mine.
 * Works offline (spends queue on the phone).
 * One currency at a time: every figure (totals, balances, settle-up, charts, rows) is in the viewer's
 * display currency (lib/currency, the trip default unless they pick another). Each entry is converted at the rate of
 * its own date, and every figure is a sum of those (lib/spend rowValue), so the page adds up. Today's
 * rate is in the footer for reference only. A spend's original amount is in its sheet, not on the row.
 * A currency added to the trip after some entries were locked has no rate in their locks (Q.3, N4): the figures are then in the
 * trip's own currency, which every lock carries, and the statement says why (lib/spend settleFigures). An entry with no amount in
 * any currency yet (saved offline before any rate arrived) makes Settle up "can't be worked out yet", never "all square".
 */
import { iconOnly } from "@/components/ui/iconOnly";
import { useHeaderSlot } from "@/lib/header-slot";
import { createPortal } from "react-dom";
import { useSwitch } from "@/lib/switches";
import { ToPayList } from "@/components/bookings/ToPay";
import clsx from "clsx";
import { Check, CloudOff, HandCoins, Plus } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRoster } from "@/lib/roster";
import { useNavigate, useSearchParams } from "react-router";
import { Avatar } from "@/components/Avatar";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { Disclosure } from "@/components/Disclosure";
import { Columns, FilterChip, HBars, Panel, Segmented, Statement } from "@/components/finance/Dash";
import { IconTile, type Tone } from "@/components/IconTile";
import { shareFraction } from "@/shared/shares";
import { ExpenseDialog, type ExpensePrefill } from "@/components/spend/ExpenseDialog";
import { SpendPrompts } from "@/components/spend/SpendPrompts";
import { RefundDialog } from "@/components/bookings/RefundDialog";
import { BookingReportDialog } from "@/components/BookingReportDialog";
import { mayChangeBooking } from "@/lib/booked";
import { planningRates, ratesFreshness } from "@/components/budget/model";
import { spendSentence } from "@/lib/money-statement";
import { CurrencyToggle, useShownCurrency } from "@/lib/currency";
import { useContent } from "@/lib/content";
import { useItemIndex } from "@/lib/items";
import { dateRange, fmtDate, fmtDay, tripToday, weekday } from "@/lib/dates";
import { friendlyStatus, usePeople, type FailedExpense } from "@/lib/people";
import { BAND_COLOR, bandOf, bookingPayments, CATEGORY_META, costDays, isEstimate, SPEND_BANDS, type SpendBand, owing, fmtLocal, fmtMoney, fmtPaid, inCur, likelyDuplicates, paidAndShare, pairDebts, refundLine, rowValue, settleFigures, splitLabel, totalIn, type SpendRow as Spend, type Transfer } from "@/lib/spend";
import { labeller, resolveToken, rosterTokenList, tokenRow } from "@/lib/spend-people";
import { localPer } from "@/shared/fx";
import { toast } from "@/lib/toast";
import { paidBackEn } from "@/lib/settle-up";
import { t } from "@/i18n";
import { type BookingReport, EXPENSE_CATEGORIES, type Expense, type ExpenseCategory } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";

/** A cost on the days it's for, in the display currency: the whole cost, or one person's part of it. */
interface Cost {
  e: Spend;
  days: string[];
  /** in scope (everyone: all of it; one person: their part); null when it has no amount in the page's currency yet (Q.3) */
  value: number | null;
  /** the whole cost, or null with `value` */
  full: number | null;
}
/** A cost with an amount in the page's currency: what the chart adds up. */
type Priced = Cost & { value: number; full: number };
const isPriced = (c: Cost): c is Priced => c.value !== null && c.full !== null;
/** How many rows the list shows before "Show all" (whole days, so a day is never cut in two). */
const FIRST_ROWS = 10;
const bandLabel = (b: SpendBand) => (b === "daily" ? t.money.dash.dayToDay : CATEGORY_META[b].label);

export default function SpendPage() {
  const people = usePeople();
  const clear = useSwitch("clear-pages");
  const { data } = useContent();
  const latest = people.state?.fx_latest;
  const rates = useMemo(() => planningRates(latest), [latest]);
  // The viewer's currency. The figures are in it unless some entry has no rate for it on its own day (Q.3): then `cur`, below, is the trip's own.
  const asked = useShownCurrency();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | undefined>();
  const [prefill, setPrefill] = useState<ExpensePrefill | undefined>();
  const [refunding, setRefunding] = useState<Spend | null>(null);
  const refundOpener = useRef<HTMLElement | null>(null);
  // A booking's row opens the booking's own form: who paid, the amount and the details are changed there.
  const [bookingEdit, setBookingEdit] = useState<{ report: BookingReport; name: string } | null>(null);
  /** The active report of a booking payment I may change (its priced one first), if any. */
  const editableReport = (e: Spend) => {
    const p = e.payment;
    if (!p || p.status !== "active" || people.readOnly) return undefined;
    const mine = p.reports.filter((r) => (r.status ?? "active") === "active" && !r.id.startsWith("tmp-") && mayChangeBooking(r, { id: people.myId, name: people.myName }));
    return mine.find((r) => r.id === p.source_report_id) ?? mine[0];
  };
  const [showAll, setShowAll] = useState(false);
  // Filters live in the URL, so Back to this page finds the chart and list as they were left.
  const [params, setParams] = useSearchParams();
  const setParam = (key: string, value: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (value) n.set(key, value);
        else n.delete(key);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get("day") ?? "") ? params.get("day") : null;
  const catParam = params.get("cat") ?? "";
  const cats = useMemo(() => new Set(catParam.split(",").filter((c): c is ExpenseCategory => c in CATEGORY_META)), [catParam]);

  const navigate = useNavigate();
  const index = useItemIndex();
  const roster = useRoster();
  // People are compared by account id (roadmap 3.16): two members with one display name are two in every total. Names come back out only to show.
  const travelers = useMemo(() => rosterTokenList(roster), [roster]);
  const label = useMemo(() => labeller(roster), [roster]);
  const whoParam = params.get("who");
  const who: string | null = whoParam ? (travelers.includes(whoParam) ? whoParam : travelers.includes(resolveToken(whoParam, roster)) ? resolveToken(whoParam, roster) : null) : null;
  const meToken = people.myId && travelers.includes(people.myId) ? people.myId : (people.myName ?? null);
  const reports = people.state?.bookings;
  const closedBookings = people.state?.closed_bookings;
  const refunds = people.state?.refunds;
  // Every booking payment, the payer's own ones too: they count toward that person's spending, and net to
  // zero in their balance (paid v, owes v), so Settle up is the same as without them.
  const booked = useMemo(() => bookingPayments([...(reports ?? []), ...(closedBookings ?? [])], index, roster, refunds), [reports, closedBookings, refunds, index, roster]);
  const twins = useMemo(() => likelyDuplicates(people.expenses, booked), [people.expenses, booked]);
  const list = useMemo<Spend[]>(() => [...people.expenses, ...booked], [people.expenses, booked]);
  // Every figure is in the display currency, each entry at its own date's rate (lib/spend rowValue), summed.
  // Payer-only costs make no debt: left out here, so Settle up is exactly what it is without them.
  // Each row once more with its people as tokens: the maths and the filters read these, the screen shows the named rows.
  const tokened = useMemo(() => new Map(list.map((e) => [e, tokenRow(e, roster)] as const)), [list, roster]);
  const idList = useMemo(() => list.map((e) => tokened.get(e) as Spend), [list, tokened]);
  // Q.3 (N4): in the viewer's currency when every entry has a rate for it on its own day, else in the trip's own currency, which every
  // lock carries; `bal` and `transfers` are null when an entry has no amount in any currency yet (never "all square").
  const fig = useMemo(() => settleFigures(idList, travelers, asked, rates), [idList, travelers, asked, rates]);
  const { cur, bal, transfers, squareAt } = fig;
  const shared = useMemo(() => list.filter((e) => e.kind === "expense"), [list]);
  const sharedIds = useMemo(() => shared.map((e) => tokened.get(e) as Spend), [shared, tokened]);
  const spent = totalIn(shared, cur, rates);
  // Rounded only here. Totals in whole units, money owed to the cent.
  const show = (v: number) => fmtMoney(v, cur);
  const owe = (v: number) => fmtMoney(v, cur, "cents");
  // A row: its value at its date's rate, exact when paid in the display currency (today's rate until it is sent, said on the row).
  // With no amount in `cur` at all (not locked, no rate yet), what was paid, in its own currency.
  const rowAmount = (e: Expense) => {
    const v = rowValue(e, cur, rates);
    if (v.value === null) return fmtPaid(e.amount, e.currency);
    return v.exact ? fmtPaid(v.value, cur) : fmtMoney(v.value, cur, "cents");
  };
  // The page's opening sentence: what I owe, or am owed, from the payments that square everyone up.
  const mineOut = (transfers ?? []).filter((tf) => tf.from === meToken);
  const mineIn = (transfers ?? []).filter((tf) => tf.to === meToken);
  const sumOf = (tfs: Transfer[]) => owe(tfs.reduce((a, tf) => a + tf.amount, 0));
  const sentence = spendSentence({
    logged: list.length > 0,
    unavailable: transfers === null,
    owe: mineOut.map((tf) => ({ who: label(tf.to), amount: owe(tf.amount) })),
    owed: mineIn.map((tf) => ({ who: label(tf.from), amount: owe(tf.amount) })),
    oweTotal: sumOf(mineOut),
    owedTotal: sumOf(mineIn),
    // Rates that are not today's matter only for a spend not sent yet: the others are locked to their own day.
    about: ratesFreshness(rates) !== "current" && list.some((e) => rowValue(e, cur, rates).estimate),
  });
  // The viewer chose a currency some entry has no rate for on its day: the figures are in the trip's own, and the page says why.
  const shownInOwn = cur !== asked ? t.money.spend.shownInOwn(cur, asked) : undefined;
  const todayRate = localPer(cur, rates);
  // Conversions only need explaining when more than one currency is in play.
  const converted = new Set([cur, ...list.map((e) => e.currency)]).size > 1;

  // Who paid what, what each person's trip cost, and where that leaves them (settle-up payments included).
  // Empty when who owes whom cannot be worked out yet (Q.3): Settle up then says so instead of a table of guesses.
  const whoPaid = useMemo(() => {
    const per = paidAndShare(sharedIds, travelers, cur, rates);
    if (!bal || !per) return [];
    // A name no roster person could be resolved to (an older row) has its own line, so its money is never folded into someone else's.
    const stray = [...bal.keys()].filter((k) => !travelers.includes(k));
    return [...travelers, ...stray].map((token) => ({ token, name: label(token), ...(per.get(token) ?? { paid: 0, share: 0 }), balance: bal.get(token) ?? 0 }));
  }, [sharedIds, travelers, cur, rates, bal, label]);
  const myShare = whoPaid.find((r) => r.token === meToken);
  const paidBack = list.some((e) => e.kind === "payment");
  // Where Settle up differs from what I and one other person paid for each other: a debt between us that it
  // folded into someone else's payment (or a payment between us that carries someone else's debt).
  const pairNotes = useMemo(() => {
    const me = meToken;
    const pairs = me && transfers ? pairDebts(owing(idList), me, travelers, cur, rates) : null;
    if (!me || !transfers || !pairs) return [];
    return [...pairs].flatMap(([other, p]) => {
      const planned = transfers.reduce((a, tf) => a + (tf.from === me && tf.to === other ? tf.amount : tf.from === other && tf.to === me ? -tf.amount : 0), 0);
      if (Math.abs(p.owe) < squareAt || Math.abs(p.owe - planned) < squareAt) return [];
      return [t.money.dash.pairExplain({ other: label(other), theyPaid: fmtMoney(p.theyPaid, cur, "cents"), iPaid: fmtMoney(p.iPaid, cur, "cents"), amount: fmtMoney(p.owe, cur, "cents"), iOwe: p.owe > 0, paidBack: p.paidBack })];
    });
  }, [idList, meToken, travelers, cur, rates, transfers, squareAt, label]);

  // Every cost on the days it's for, scoped to everyone or one person's part.
  const costs = useMemo<Cost[]>(
    () =>
      shared
        .filter((e) => !who || (tokened.get(e) as Spend).split.includes(who))
        .map((e) => {
          // null: no amount in any currency yet (Q.3). Listed with what was paid; left out of the chart's sums, which the page says.
          const full = rowValue(e, cur, rates).value;
          return { e, days: costDays(e, index), full, value: full === null ? null : who ? full * shareFraction(tokened.get(e) as Spend, who) : full };
        }),
    [shared, who, cur, rates, index, tokened],
  );
  const inCats = useMemo(() => (cats.size ? costs.filter((c) => cats.has(c.e.category)) : costs), [costs, cats]);
  // The chart adds up only costs with an amount (Q.3); one without is still in the list, and the page says the figures are not complete.
  const pricedCosts = useMemo(() => costs.filter(isPriced), [costs]);
  const pricedInCats = useMemo(() => inCats.filter(isPriced), [inCats]);
  // The category rows under the chart: the whole trip, or the picked day's part of each cost.
  const catRows = useMemo(() => {
    const per = new Map<ExpenseCategory, number>();
    for (const c of pricedCosts) if (!day || c.days.includes(day)) per.set(c.e.category, (per.get(c.e.category) ?? 0) + (day ? c.value / c.days.length : c.value));
    return EXPENSE_CATEGORIES.map((c) => ({ key: c, label: CATEGORY_META[c].label, value: per.get(c) ?? 0, color: BAND_COLOR[bandOf(c)] })).sort((a, z) => z.value - a.value);
  }, [pricedCosts, day]);
  const chartTotal = pricedInCats.reduce((a, c) => a + c.value, 0);
  const start = data?.trip.start;
  const end = data?.trip.end;
  const tripDays = start && end ? dateRange(start, end).length : 0;

  // A column per trip day (quiet days show as gaps), plus any day outside the trip with a cost.
  const dayCols = useMemo(() => {
    const per = new Map<string, Map<SpendBand, number>>();
    for (const c of pricedInCats)
      for (const d of c.days) {
        const m = per.get(d) ?? new Map<SpendBand, number>();
        const band = bandOf(c.e.category);
        m.set(band, (m.get(band) ?? 0) + c.value / c.days.length);
        per.set(d, m);
      }
    const all = new Set(per.keys());
    if (start && end) for (const d of dateRange(start, end)) all.add(d);
    return [...all].sort().map((d) => {
      const parts = SPEND_BANDS.map((b) => ({ key: b, color: BAND_COLOR[b], value: per.get(d)?.get(b) ?? 0 })).filter((p) => p.value > 0);
      const value = parts.reduce((a, p) => a + p.value, 0);
      return {
        key: d,
        label: String(Number(d.slice(8))),
        sub: weekday(d).charAt(0),
        value,
        parts,
        // The bands in words too, so the colours are never the only way to read a column.
        tip: `${t.money.dash.dayTip(fmtDay(d), fmtMoney(value, cur))}${parts.length > 1 ? ` (${parts.map((p) => `${bandLabel(p.key)} ${fmtMoney(p.value, cur)}`).join(", ")})` : ""}`,
        muted: !!(start && end && (d < start || d > end)),
      };
    });
  }, [pricedInCats, cur, start, end]);
  const bandsShown = useMemo(() => SPEND_BANDS.filter((b) => pricedInCats.some((c) => bandOf(c.e.category) === b)).reverse(), [pricedInCats]);

  // The list: costs under the first day they're for (a picked day: everything that day cost, as that day's
  // part), settle-up payments on their own date. Newest first.
  const filtered = !!(day || who || cats.size);
  const rows = useMemo(() => {
    const out: { e: Spend; date: string; part?: number; span: number }[] = [];
    for (const c of inCats) {
      if (day && !c.days.includes(day)) continue;
      const v = c.value === null ? null : day ? c.value / c.days.length : c.value;
      out.push({ e: c.e, date: day ?? c.days[0], part: v !== null && c.full !== null && Math.abs(v - c.full) > 1e-9 ? v : undefined, span: c.days.length });
    }
    if (!cats.size) for (const e of list) if (e.kind === "payment" && (!day || e.date === day) && (!who || (tokened.get(e) as Spend).paid_by === who || (tokened.get(e) as Spend).split.includes(who))) out.push({ e, date: e.date, span: 1 });
    return out;
  }, [inCats, list, day, who, cats, tokened]);
  const byDate = useMemo(() => {
    const m = new Map<string, typeof rows>();
    for (const r of rows) m.set(r.date, [...(m.get(r.date) ?? []), r]);
    return [...m].sort(([a], [z]) => z.localeCompare(a));
  }, [rows]);
  // Whole days until there are about ten rows; a filtered list is short already.
  const firstDays = useMemo(() => {
    let n = 0;
    let i = 0;
    while (i < byDate.length && n < FIRST_ROWS) n += byDate[i++][1].length;
    return i;
  }, [byDate]);
  const clipped = !filtered && !showAll && firstDays < byDate.length;
  const listed = clipped ? byDate.slice(0, firstDays) : byDate;

  const pickDay = (key: string) => setParam("day", day === key ? null : key);
  const toggleCat = (c: ExpenseCategory) => {
    const next = new Set(cats);
    if (!next.delete(c)) next.add(c);
    setParam("cat", [...next].join(",") || null);
  };
  const clearFilters = () =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        for (const k of ["day", "cat", "who"]) n.delete(k);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );

  // Recorded in the currency the transfer is shown in, to the cent. Its value in that
  // currency is then exactly that amount (rowValue: paid in the display currency), so both people show 0.00
  // here whatever today's rate does before it syncs. The server locks its local value at today's rate, like any spend.
  const markPaid = async (tf: Transfer) => {
    try {
      const { row } = await people.saveExpense({
        kind: "payment",
        paid_by: tf.from,
        amount: Math.round(tf.amount * 100) / 100,
        currency: cur,
        // Saved in English (data); the list shows it in the viewer's language.
        description: paidBackEn(label(tf.from), label(tf.to)),
        category: "other",
        date: tripToday(),
        split: [tf.to],
      });
      // One tap undoes a slip of the thumb, sent or still waiting on the phone (deleteExpense queues too).
      toast.success(t.money.spend.markedPaid, { label: t.common.undo, onClick: () => void people.deleteExpense(row.id).catch(() => {}) });
    } catch {
      /* toast shown */
    }
  };

  const slot = useHeaderSlot();
  const add = () => {
    setEditing(undefined);
    setPrefill(undefined);
    setOpen(true);
  };
  const addFromPrompt = (p: ExpensePrefill) => {
    setEditing(undefined);
    setPrefill(p);
    setOpen(true);
  };
  // One Add at each width (W-F12): in the header from laptop width, in the thumb zone on a phone.
  const addButton = (
    <button type="button" onClick={add} disabled={!people.myName} className="btn btn-primary hidden lg:inline-flex">
      <Plus size={18} aria-hidden /> {t.money.spend.addSpend}
    </button>
  );

  return (
    <FeatureScaffold
      group="spend"
      // No lede: the page opens with its own sentence (what I owe or am owed), D.9.
      about=""
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <CurrencyToggle />
          {addButton}
        </div>
      }
    >
      {/* A container: Settle up goes beside the chart and list only where both have room, which large text can take away on a
          laptop (roadmap D.18a). */}
      <div className="@container space-y-4">
        {people.failedExpenses.length > 0 && (
          <FailedSpends
            failed={people.failedExpenses}
            list={list}
            onEdit={(row) => {
              setEditing(row);
              setPrefill(undefined);
              setOpen(true);
            }}
          />
        )}
        <SpendPrompts onAdd={addFromPrompt} />
        <ToPayList />
        {list.length > 0 && (
          <Statement
            label={t.shell.nav.spend.label}
            sentence={sentence}
            note={shownInOwn ? <span data-testid="spend-shown-in-own">{shownInOwn}</span> : undefined}
            // No figures when a spend has no amount yet (Q.3): the sentence says so, rather than a total that leaves it out.
            rows={
              spent === null
                ? []
                : [
                    { label: t.money.dash.spentTogether, sub: t.money.dash.spentTogetherSub, value: show(spent) },
                    // Splits differ (a room for two, a flight for one), so the even average isn't anyone's real share.
                    ...(myShare
                      ? [
                          { label: t.money.dash.yourShare, value: show(myShare.share) },
                          { label: t.money.dash.youPaid, value: show(myShare.paid) },
                        ]
                      : [{ label: t.money.dash.perPerson, value: show(spent / Math.max(1, travelers.length)) }]),
                  ]
            }
          />
        )}

        {list.length === 0 ? (
          // Nothing logged: the sentence is the empty state's title, and the one Add is the page's own (header or thumb zone).
          <EmptyState title={sentence} body={t.money.spend.noSpendsBody} />
        ) : (
          // Laptop: chart and list on the left, Settle up beside them and in view while the list scrolls.
          <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:@min-[42rem]:grid-cols-[minmax(0,1fr)_21rem] lg:@min-[42rem]:items-start">
            <div data-settle-slot className="lg:@min-[42rem]:sticky lg:@min-[42rem]:top-6 lg:@min-[42rem]:order-2">
              <SettleUp transfers={transfers} rows={whoPaid} me={meToken} label={label} paidBack={paidBack} pairNotes={pairNotes} squareAt={squareAt} fmt={show} owe={owe} onMarkPaid={markPaid} />
            </div>

            <div className="grid min-w-0 gap-4">
              <Panel
                title={t.money.dash.costByDay}
                aside={
                  <Segmented
                    label={t.money.dash.whose}
                    value={who ?? ""}
                    onChange={(k) => setParam("who", k || null)}
                    options={[{ id: "", label: t.money.dash.everyone }, ...travelers.map((n) => ({ id: n, label: label(n) }))]}
                  />
                }
              >
                <p className="mb-5 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <span className="font-display text-2xl leading-none font-medium tabular-nums text-ink">{show(chartTotal)}</span>
                  {tripDays > 0 && <span className="text-meta text-ink-3">{t.money.dash.perDayOver(show(chartTotal / tripDays), tripDays)}</span>}
                </p>
                <Columns cols={dayCols} fmt={show} selected={day} onSelect={pickDay} hint={clear ? "" : t.money.dash.dayHint} />
                {bandsShown.length > 1 && (
                  <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
                    {bandsShown.map((b) => (
                      <li key={b} className="inline-flex items-center gap-1.5">
                        <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: BAND_COLOR[b] }} />
                        {bandLabel(b)}
                      </li>
                    ))}
                  </ul>
                )}
                {/* The detail the columns can't show: every category with its amount, for the trip or the picked day. Tap to filter. */}
                <div className="mt-5 border-t border-line pt-4">
                  <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-semibold text-ink">
                    {day ? fmtDay(day) : t.money.dash.byCategory}
                    {!clear && <span className="text-xs font-normal text-ink-3">{t.money.dash.tapCategory}</span>}
                  </h3>
                  <HBars rows={catRows} fmt={show} pressed={cats} onSelect={toggleCat} />
                </div>
                {!clear && <p className="mt-4 text-xs leading-relaxed text-ink-3">{t.money.dash.dayPlacement}</p>}
              </Panel>

              <p role="status" className="sr-only">
                {t.explore.shown(rows.length)}
              </p>
              <Panel
                id="spends"
                className="scroll-mt-[calc(4.5rem+env(safe-area-inset-top))] lg:scroll-mt-6"
                title={t.money.dash.allSpends}
                aside={
                  filtered && (
                    <span className="flex flex-wrap items-center justify-end gap-1.5">
                      {day && <FilterChip label={fmtDate(day)} onClear={() => setParam("day", null)} />}
                      {who && <FilterChip label={label(who)} onClear={() => setParam("who", null)} />}
                      {[...cats].map((c) => (
                        <FilterChip key={c} label={CATEGORY_META[c].label} onClear={() => toggleCat(c)} />
                      ))}
                    </span>
                  )
                }
              >
                <div className="-mx-4 -mb-4 sm:-mx-5 sm:-mb-5">
                  {rows.length === 0 && (
                    <div className="border-t border-line px-4 py-6 text-center sm:px-5">
                      <p className="text-sm text-ink-2">{t.money.dash.noneMatch}</p>
                      <button type="button" onClick={clearFilters} className="btn btn-secondary btn-sm mt-3">
                        {t.money.dash.clearFilters}
                      </button>
                    </div>
                  )}
                  {listed.map(([date, group]) => {
                    // Only a picked day gets a total: what that day cost, the parts listed under it and the chart's column.
                    // Otherwise a hotel sits whole under its first night, and a sum here would disagree with the chart.
                    // Adds the costs with an amount (Q.3: one with none is listed with what was paid, and the page says the figures are not complete).
                    const dayTotal = day ? group.reduce((a, r) => a + (r.e.kind === "expense" ? (r.part ?? rowValue(r.e, cur, rates).value ?? 0) : 0), 0) : 0;
                    return (
                      <section key={date} className="border-t border-line">
                        <h3 className="flex items-baseline justify-between gap-3 bg-sunken/60 px-4 py-2 text-meta font-semibold text-ink-2 sm:px-5">
                          {fmtDay(date)}
                          {dayTotal > 0 && <span className="tabular-nums">{fmtMoney(dayTotal, cur, "cents")}</span>}
                        </h3>
                        <ul className="divide-y divide-line">
                          {group.map(({ e, part, span }) => (
                            <SpendRow
                              key={e.id}
                              e={e}
                              amount={part == null ? rowAmount(e) : fmtMoney(part, cur, "cents")}
                              // A part of a cost (one night, one person's part) names the whole; a whole one says how long it runs.
                              note={part != null ? t.money.dash.partOf(rowAmount(e)) : span > 1 ? (e.category === "lodging" ? t.money.dash.overNights(span) : t.money.dash.overDays(span)) : undefined}
                              // Refunds are in the local currency at the booking's locked rate, so back through the same lock.
                              refundFmt={(local) => {
                                // A refund's value in the page's currency at the payment's lock; in the trip's own when the lock has no rate for it (Q.3).
                                const v = inCur(local, cur, e.fx ?? rates);
                                return v === null ? fmtLocal(local) : show(v);
                              }}
                              pending={people.pendingExpenseIds.has(e.id)}
                              twin={twins.has(e.id)}
                              editsBooking={!!editableReport(e)}
                              all={travelers}
                              onOpen={(opener) => {
                                const report = editableReport(e);
                                if (report) {
                                  setBookingEdit({ report, name: e.description });
                                  return;
                                }
                                if (e.payment) {
                                  refundOpener.current = opener;
                                  setRefunding(e);
                                  return;
                                }
                                if (e.booking_id) {
                                  navigate(`/bookings?open=${encodeURIComponent(e.target_id ?? "")}`);
                                  return;
                                }
                                setEditing(e);
                                setPrefill(undefined);
                                setOpen(true);
                              }}
                            />
                          ))}
                        </ul>
                      </section>
                    );
                  })}
                  {!filtered && firstDays < byDate.length && (
                    <div className="border-t border-line p-2">
                      <button type="button" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)} className="press min-h-11 w-full rounded-xl text-sm font-medium text-ink-2 hover:bg-sunken hover:text-ink">
                        {showAll ? t.money.dash.showFewerRows : t.money.dash.showAllRows(rows.length)}
                      </button>
                    </div>
                  )}
                </div>
              </Panel>
            </div>
          </div>
        )}

        {clear && list.length > 0 && (
          <Disclosure title={t.money.dash.aboutAmounts} variant="card">
            <div className="space-y-2 text-sm leading-relaxed text-ink-2">
              <p>{t.money.dash.dayPlacement}</p>
              {converted && (
                <p>
                  {t.money.spend.rateNote}
                  {cur !== tripSettings().money.localCurrency && todayRate !== undefined && ` ${t.money.spend.shownIn(cur, todayRate, rates.asOf && !rates.fallback ? fmtDate(rates.asOf) : undefined)}`}
                </p>
              )}
            </div>
          </Disclosure>
        )}
        {!clear && converted && (
          <p className="text-xs leading-relaxed text-ink-3">
            {t.money.spend.rateNote}
            {cur !== tripSettings().money.localCurrency && todayRate !== undefined && ` ${t.money.spend.shownIn(cur, todayRate, rates.asOf && !rates.fallback ? fmtDate(rates.asOf) : undefined)}`}
          </p>
        )}
      </div>

      {/* Thumb zone on a phone: the page's one Add, centred above the tab bar where every other page has its round Add
          (the capture button stays off this page: app/Shell NO_ADD_BUTTON), with its word, as buttons have (D.11). */}
      {clear ? (
        // In the header, where every other page has its "+": a button over the list covered the rows' words.
        slot &&
        createPortal(
          <button type="button" onClick={add} disabled={!people.myName} aria-label={t.money.spend.addSpend} title={t.money.spend.addSpend} {...iconOnly("add")} className="capture-add btn btn-primary press size-[44px] min-h-0 shrink-0 rounded-full p-0 lg:hidden">
            <Plus size={22} strokeWidth={2} aria-hidden />
          </button>,
          slot,
        )
      ) : (
      <div className="pointer-events-none sticky bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom)+0.75rem)] z-10 mt-4 flex justify-center lg:hidden">
        <button type="button" onClick={add} disabled={!people.myName} className="btn btn-primary press pointer-events-auto h-14 rounded-full px-6 shadow-card">
          <Plus size={22} strokeWidth={2} aria-hidden /> {t.money.spend.addSpend}
        </button>
      </div>
      )}
      <ExpenseDialog open={open} onClose={() => setOpen(false)} editing={editing} prefill={prefill} items={index} />
      {refunding?.payment && <RefundDialog open payment={refunding.payment} name={refunding.description} opener={refundOpener.current} onClose={() => setRefunding(null)} />}
      {bookingEdit && (
        <BookingReportDialog open onClose={() => setBookingEdit(null)} targetId={bookingEdit.report.target_id} itemName={bookingEdit.name} editing={bookingEdit.report} />
      )}
    </FeatureScaffold>
  );
}

/**
 * Who still has to pay whom, the viewer's own payments first with Mark as paid right under the line it
 * settles. Behind one tap: what each person paid, what their trip cost and the difference, which is all a
 * balance is. Open by default beside the chart on a laptop, closed on a phone.
 */
export function SettleUp({
  transfers,
  rows,
  me,
  label,
  paidBack,
  pairNotes,
  squareAt,
  fmt,
  owe,
  onMarkPaid,
}: {
  /** generated: why a debt between me and one other person isn't a payment above */
  pairNotes: string[];
  /** null: who owes whom cannot be worked out yet (Q.3), said in words, never "everyone is square" */
  transfers: Transfer[] | null;
  rows: { token: string; name: string; paid: number; share: number; balance: number }[];
  me?: string | null;
  /** A person (an account id, or an unresolved name) as shown. */
  label: (token: string) => string;
  paidBack: boolean;
  squareAt: number;
  fmt: (v: number) => string;
  owe: (v: number) => string;
  onMarkPaid: (tf: Transfer) => void;
}) {
  // "How this is worked out" opens by default only where Settle up sits beside the chart (roadmap D.18b). That depends on the
  // page's box, not the window (large text can take the room away on a laptop), so ask the slot's own style once, before paint:
  // it is `order: 2` only in the two-column layout.
  const slotRef = useRef<HTMLDivElement>(null);
  const [beside, setBeside] = useState(false);
  useLayoutEffect(() => {
    const slot = slotRef.current?.closest("[data-settle-slot]");
    if (slot) setBeside(getComputedStyle(slot).order === "2");
  }, []);
  if (transfers === null)
    return (
      <Panel title={t.money.dash.settleUp}>
        <p className="text-sm text-ink-2" data-testid="settle-unavailable">
          {t.money.dash.settleUnavailable}
        </p>
      </Panel>
    );
  const mineFirst = [...transfers].sort((a, z) => Number(z.from === me || z.to === me) - Number(a.from === me || a.to === me));
  return (
    <Panel title={t.money.dash.settleUp}>
      {transfers.length === 0 ? (
        <p className="text-sm text-ink-2">{t.money.dash.everyoneSquare}</p>
      ) : (
        <ul className="-mt-1 divide-y divide-line">
          {mineFirst.map((tf) => {
            const involved = tf.from === me || tf.to === me;
            return (
              <li key={`${tf.from}-${tf.to}`} className="py-3 first:pt-0 last:pb-1">
                {/* The amount beside the words, or under them when both do not fit on a line (large text, roadmap D.18a). */}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="flex shrink-0 -space-x-1.5">
                    <Avatar name={label(tf.from)} size={28} decorative />
                    <Avatar name={label(tf.to)} size={28} decorative />
                  </span>
                  <span className={clsx("min-w-0 flex-[1_1_5rem] text-copy text-ink", involved && "font-medium")}>{tf.from === me ? t.money.dash.youPay(label(tf.to)) : tf.to === me ? t.money.dash.paysYou(label(tf.from)) : t.money.dash.pays(label(tf.from), label(tf.to))}</span>
                  <span className="ml-auto shrink-0 font-semibold tabular-nums text-ink">{owe(tf.amount)}</span>
                </div>
                {involved && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <button type="button" onClick={() => onMarkPaid(tf)} className="btn btn-secondary">
                      <Check size={16} aria-hidden /> {t.money.spend.markPaid}
                    </button>
                    <span className="text-xs text-ink-3">{t.money.dash.markPaidHint}</span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div ref={slotRef}>
      <Disclosure key={String(beside)} title={t.money.dash.howWorked} defaultOpen={beside} className="mt-2 border-t border-line pt-1">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-ink-3">
              <th scope="col" className="sr-only">{t.money.dash.whose}</th>
              <th scope="col" className="pb-1.5 text-right font-medium">{t.money.dash.colPaid}</th>
              <th scope="col" className="pb-1.5 text-right font-medium">{t.money.dash.colCost}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const sq = Math.abs(r.balance) < squareAt;
              return (
                <tr key={r.token} className="border-t border-line align-top">
                  <th scope="row" className="py-2 text-left font-normal">
                    <span className="flex items-center gap-2 text-ink">
                      <Avatar name={r.name} size={20} decorative />
                      {r.name}
                    </span>
                    <span className={clsx("mt-0.5 block text-xs", sq ? "text-ink-3" : "font-medium text-ink-2")}>
                      {sq ? t.money.dash.isSquare : r.balance > 0 ? t.money.dash.getsBack(owe(r.balance)) : t.money.dash.owesAmount(owe(r.balance))}
                    </span>
                  </th>
                  <td className="py-2 text-right tabular-nums text-ink">{fmt(r.paid)}</td>
                  <td className="py-2 text-right tabular-nums text-ink">{fmt(r.share)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-xs leading-relaxed text-ink-3">
          {t.money.dash.howWorkedBody}
          {paidBack && ` ${t.money.dash.afterPayback}`}
        </p>
        {pairNotes.length > 0 && (
          <div className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-ink-2">
            {pairNotes.map((line) => (
              <p key={line} className="mb-1.5">
                {line}
              </p>
            ))}
            <p className="text-ink-3">{t.money.dash.pairFolded}</p>
          </div>
        )}
      </Disclosure>
      </div>
    </Panel>
  );
}

/** Queued spends the server refused (M4): kept on this phone until fixed, retried or discarded. */
function FailedSpends({ failed, list, onEdit }: { failed: FailedExpense[]; list: Expense[]; onEdit: (row: Expense) => void }) {
  const people = usePeople();
  const act = (run: Promise<void>) => run.catch(() => toast.error(t.people.offlineCopyFailed));
  return (
    <Panel title={t.money.spend.failedTitle}>
      <p className="mb-3 text-sm text-ink-2">{t.money.spend.failedBody}</p>
      <ul className="divide-y divide-line">
        {failed.map((f) => {
          const row = f.row ?? list.find((e) => e.id === f.id);
          const title = row ? expenseTitle(row) : f.id;
          if (f.conflict) {
            const gone = f.conflict === "deleted";
            return (
              <li key={f.rev} className="space-y-2 py-2.5">
                <span className="block">
                  <span className="line-clamp-2 text-copy text-ink [overflow-wrap:anywhere]" title={title}>{f.op === "delete" ? t.money.spend.failedDeletion(title) : title}</span>
                  <span className="block text-xs text-ink-3">{gone ? t.money.spend.conflictDeleted : t.money.spend.conflictChanged}</span>
                </span>
                <span className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => void act(people.resolveConflict(f.rev, "latest"))} className="btn btn-secondary btn-sm">{gone ? t.money.spend.conflictKeepDeleted : t.money.spend.conflictUseLatest}</button>
                  <button type="button" onClick={() => void act(people.resolveConflict(f.rev, "mine"))} className="btn btn-secondary btn-sm">{gone ? t.money.spend.conflictRestore : t.money.spend.conflictApplyMine}</button>
                </span>
              </li>
            );
          }
          return (
            <li key={f.rev} className="space-y-2 py-2.5">
              <span className="block">
                <span className="line-clamp-2 text-copy text-ink [overflow-wrap:anywhere]" title={title}>
                  {f.op === "delete" ? t.money.spend.failedDeletion(title) : title}
                  {f.row && <span className="ml-2 tabular-nums text-ink-3">{fmtPaid(f.row.amount, f.row.currency)}</span>}
                </span>
                <span className="block text-xs text-ink-3">{friendlyStatus(f.status)}</span>
              </span>
              <span className="flex flex-wrap gap-2">
                {f.op === "put" && f.row && (
                  <button type="button" onClick={() => onEdit(f.row!)} className="btn btn-secondary btn-sm">
                    {t.common.edit}
                  </button>
                )}
                <button type="button" onClick={() => void act(people.retryFailedExpense(f.rev))} className="btn btn-secondary btn-sm">
                  {t.common.retry}
                </button>
                <button type="button" onClick={() => void act(people.discardFailedExpense(f.rev))} className="btn btn-secondary btn-sm">
                  {t.money.spend.discard}
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function SpendRow({ e, amount, note, refundFmt, pending, twin, all, editsBooking, onOpen }: { e: Spend; amount: string; /** under the amount: "of A$985.72", "3 nights" */ note?: string; refundFmt: (local: number) => string; pending: boolean; twin: boolean; all: string[]; /** tapping opens the booking's edit form */ editsBooking?: boolean; onOpen: (opener: HTMLElement) => void }) {
  const tile = e.kind === "payment" ? { icon: HandCoins, tone: "ink" as Tone } : CATEGORY_META[e.category];
  return (
    <li>
      {/* The amount beside the words, or under them when both do not fit on a line (large text, roadmap D.18a). */}
      <button type="button" onClick={(ev) => onOpen(ev.currentTarget)} className="press flex min-h-14 w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-sunken sm:px-5">
        <IconTile icon={tile.icon} tone={tile.tone} />
        <span className="min-w-0 flex-[1_1_6rem]">
          <span className="line-clamp-2 text-copy text-ink [overflow-wrap:anywhere]" title={expenseTitle(e)}>{expenseTitle(e)}</span>
          <span className="block text-xs text-ink-3">
            {e.booking_id && `${t.money.spend.fromBooking} · `}
            {e.kind === "payment" ? `${e.paid_by} → ${e.split[0]}` : t.money.spend.paid(e.paid_by, splitLabel(e.split, all, e.shares))}
            {e.payment && (e.payment.status === "closed" || e.payment.received_local > 0 || e.payment.pending_local > 0) && <span className="mt-0.5 block text-highlight">{refundLine(e.payment, refundFmt)}</span>}
            {twin && <span className="mt-0.5 block text-highlight">{t.money.spend.twinOfBooking}</span>}
            {editsBooking && <span className="mt-0.5 block text-ink-2 underline decoration-line underline-offset-2">{t.money.spend.editTheBooking}</span>}
            {pending && (
              <span className="ml-2 inline-flex items-center gap-1 text-highlight">
                <CloudOff size={12} aria-hidden /> <span>{t.money.spend.notSynced}</span>
                {isEstimate(e) && <span>· {t.money.spend.todaysRate}</span>}
              </span>
            )}
          </span>
        </span>
        <span className={clsx("ml-auto shrink-0 text-right tabular-nums", e.kind === "payment" ? "text-ink-3" : "font-semibold text-ink")}>
          {amount}
          {note && <span className="block text-xs font-normal text-ink-3">{note}</span>}
        </span>
      </button>
    </li>
  );
}

/** A spend's description; an untouched settle-up payment reads in the viewer's language. */
function expenseTitle(e: Expense): string {
  if (e.kind === "payment" && e.split.length === 1 && e.description === paidBackEn(e.paid_by, e.split[0])) return t.money.spend.paidBack(e.paid_by, e.split[0]);
  return e.description;
}
