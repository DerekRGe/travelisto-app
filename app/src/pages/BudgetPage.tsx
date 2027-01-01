/**
 * /budget, read like a statement (D.9): one sentence that says whether we are within the target, one plain line on how
 * firm that number is, the figures as a table, then where the money goes and every cost grouped by category. Tapping
 * a bar filters the list. Everything is per person except the group rows and the costs left out of the target
 * (marked "group").
 * Every line is what its bookings (D1) have cost so far plus, for anyone not booked (or booked
 * without a cost), their share of the best other price: actual_local ?? live price quote (D1) ?? estimate.
 */
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ChevronDown, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { bookedCosts, budgetCategoryKey, money, ratesFreshness, firmnessOf, useBudget, type Currency, type Line, type LiveQuote } from "@/components/budget/model";
import { FilterChip, FirmBar, FirmLegend, FirmSwatch, firmLabel, HBars, Panel, Segmented, Statement } from "@/components/finance/Dash";
import { CurrencyToggle, useShownCurrency } from "@/lib/currency";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { PrivatePlanNotice } from "@/components/PrivatePlanNotice";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { useContent } from "@/lib/content";
import { fmtDate } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { normaliseQuote, useQuoteContext } from "@/lib/quotes";
import { t } from "@/i18n";
import { scrollBehavior } from "@/lib/motion";
import { partySize } from "@/lib/roster";
import { tripCurrencies, tripSettings } from "@/shared/trip-settings";
import { budgetSentence, firmnessLine } from "@/lib/money-statement";

/** A budget.csv category in the current language (data stays English ids; a known synonym reads as its category, W-F27). */
export const catLabel = (c: string) => t.money.budget.categories[budgetCategoryKey(c)] ?? c[0].toUpperCase() + c.slice(1);

type B = ReturnType<typeof useBudget>;
type Fmt = (local: number) => string;
type By = "category" | "city";
type Filter = { by: By; key: string } | null;

export default function BudgetPage() {
  const { data, status, reload, private: priv } = useContent();
  const clear = useSwitch("clear-pages");
  const people = usePeople();
  const qc = useQuoteContext();
  const quotes = people.state?.quotes;
  // Latest convertible quote per item, as a trip total in local currency.
  const live = useMemo(() => {
    const m = new Map<string, LiveQuote>();
    const sorted = [...(quotes ?? [])].filter((q) => !q.id.startsWith("tmp-")).sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const q of sorted) {
      if (m.has(q.target_id)) continue;
      const n = normaliseQuote(q, qc);
      if (n.totalLocal !== undefined) m.set(q.target_id, { local: Math.round(n.totalLocal), at: q.created_at, who: q.user });
    }
    return m;
  }, [quotes, qc]);
  // What each booked item has cost so far and who it covers (each booking at the rate locked on the day it was paid).
  const active = people.state?.bookings;
  const closed = people.state?.closed_bookings;
  const refunds = people.state?.refunds;
  const booked = useMemo(() => bookedCosts(data, [...(active ?? []), ...(closed ?? [])], people.state?.fx_latest, refunds), [data, active, closed, refunds, people.state?.fx_latest]);
  const b = useBudget(data?.budget, live, people.state?.fx_latest, booked);
  const cur = useShownCurrency();
  const m = (local: number) => money(local, cur, b.rates);
  const pp = (local: number) => money(local / partySize(), cur, b.rates);
  // The tapped slice lives in the URL, so Back to this page finds the list as it was left.
  const [params, setParams] = useSearchParams();
  const byParam = params.get("by");
  const keyParam = params.get("key");
  const filter: Filter = (byParam === "category" || byParam === "city") && keyParam !== null ? { by: byParam, key: keyParam } : null;
  const setFilter = (f: Filter) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.delete("by");
        n.delete("key");
        if (f) {
          n.set("by", f.by);
          n.set("key", f.key);
        }
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  const [by, setBy] = useState<By>(filter?.by ?? "category");
  const notCounted = b.excluded.filter((l) => l.cost !== 0 || l.est !== 0);

  const ratesNote = `${Object.keys(b.rates.rates).length > 0 ? `${t.money.budget.planningRates(b.rates.asOf, rateList(b.rates.rates))} ` : ""}${t.money.budget.paidRate}`;
  return (
    <>
      <PageHeader
        word="budget"
        title={t.shell.nav.budget.label}
        actions={<CurrencyToggle />}
      />
      {!data && status === "error" ? (
        <LoadError onRetry={reload} />
      ) : priv.status === "error" ? (
        // The budget is in the travelers' part: unavailable is not the same as "no costs yet".
        <PrivatePlanNotice priv={priv} />
      ) : !data || priv.status === "loading" ? (
        <div className="space-y-4" aria-busy>
          <Skeleton className="h-56" />
          <Skeleton className="h-72" />
        </div>
      ) : b.lines.length === 0 ? (
        <EmptyState title={t.money.budget.noCosts} body={t.money.budget.noCostsBody} />
      ) : (
        <div className="space-y-4">
          <PrivatePlanNotice priv={priv} />
          <RatesNotice rates={b.rates} />
          <BudgetStatement b={b} m={m} pp={pp} cur={cur} about={ratesFreshness(b.rates) !== "current"} />

          <div className={clsx("grid grid-cols-[minmax(0,1fr)] gap-4 lg:items-start", notCounted.length > 0 && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]")}>
            <Panel
              title={t.money.budget.whereItGoes}
              aside={
                <Segmented
                  label={t.money.budget.groupBy}
                  value={by}
                  onChange={(k) => {
                    setBy(k);
                    setFilter(null);
                  }}
                  options={[
                    { id: "category", label: t.money.budget.category },
                    { id: "city", label: t.money.budget.city },
                  ]}
                />
              }
            >
              <Breakdown b={b} by={by} pp={pp} filter={filter} onFilter={setFilter} />
            </Panel>

            {notCounted.length > 0 && (
                <Panel title={t.money.dash.notCounted}>
                  <ul className="divide-y divide-line">
                    {notCounted.map((l) => (
                      <li key={l.i} className="flex items-baseline justify-between gap-3 py-2 text-sm first:pt-0 last:pb-0">
                        <span className="min-w-0 text-ink-2 [overflow-wrap:anywhere]">{l.item}</span>
                        <span className="shrink-0 text-right tabular-nums text-ink">
                          {m(l.cost)}
                          <span className="block text-xs text-ink-3">{t.money.dash.group}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </Panel>
            )}
          </div>

          <Panel
            id="costs"
            className="scroll-mt-[calc(4.5rem+env(safe-area-inset-top))] lg:scroll-mt-6"
            title={t.money.dash.everyCost}
            aside={filter && <FilterChip label={filter.by === "category" ? catLabel(filter.key) : filter.key || t.money.budget.wholeTrip} onClear={() => setFilter(null)} />}
          >
            <CostList b={b} m={m} pp={pp} filter={filter} />
          </Panel>

          {data.budget.summaryHtml && (
            <Disclosure title={t.money.budget.notes} variant="card">
              <DocContent html={data.budget.summaryHtml} />
            </Disclosure>
          )}
          {clear ? (
            <Disclosure title={t.money.dash.aboutAmounts} variant="card">
              <p className="text-sm leading-relaxed text-ink-2">{ratesNote}</p>
            </Disclosure>
          ) : (
            <p className="text-xs leading-relaxed text-ink-3">{ratesNote}</p>
          )}
        </div>
      )}
    </>
  );
}

/** "1 XAB = 4.65 XLC, 1 XBC = 6.6 XLC": each of the trip's currencies with a rate, against the trip's own. */
function rateList(rates: Record<string, number>): string {
  const local = tripSettings().money.localCurrency;
  return tripCurrencies()
    .filter((c) => c !== local && rates[c] !== undefined)
    .map((c) => `1 ${c} = ${rates[c]} ${local}`)
    .join(", ");
}

/** Above the figures whenever the rates are not today's: which date they are from, and that they may be off (D.1, W-F3). */
export function RatesNotice({ rates, now }: { rates: B["rates"]; now?: number }) {
  const kind = ratesFreshness(rates, now);
  if (kind === "current") return null;
  if (kind !== "none" && !rates.asOf) return null;
  // No rates at all: only a trip with other currencies has anything to say.
  if (kind === "none" && tripCurrencies().length < 2) return null;
  const text = kind === "none" ? t.money.budget.ratesNone(tripSettings().money.localCurrency) : (kind === "fallback" ? t.money.budget.ratesFallback : t.money.budget.ratesOld)(fmtDate(rates.asOf as string, true));
  return (
    <p role="status" data-testid="rates-notice" data-kind={kind} className="flex items-start gap-2 rounded-xl bg-highlight-soft px-3.5 py-2.5 text-sm text-ink-2">
      <Info size={16} className="mt-0.5 shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0">{text}</span>
    </p>
  );
}

/**
 * The opening statement: are we within the target (or, with none, what we expect to spend each), how firm that is in
 * plain words, then the figures as a table. Over the target is a problem (mark and words in ink), never the action colour.
 */
function BudgetStatement({ b, m, pp, cur, about }: { b: B; m: Fmt; pp: Fmt; cur: Currency; about: boolean }) {
  const each = (local: number) => money(local, cur, b.rates);
  const perPerson = b.targetEst / partySize();
  const targetPP = b.targetLocal === undefined ? undefined : b.targetLocal / partySize();
  const said = budgetSentence({ expected: perPerson, target: targetPP, about }, each);
  const d = t.money.dash;
  const rows = [
    { label: d.expectedEach, value: pp(b.targetEst) },
    ...(targetPP === undefined ? [] : [{ label: d.targetEach, value: each(targetPP) }]),
    { label: d.expectedGroup, value: m(b.targetEst) },
    { label: d.paidSoFar, value: b.actualCount ? m(b.actual) : t.money.budget.nothingSpent, sub: b.actualCount ? <>{d.paidSub(b.actualCount)}{cur !== tripSettings().money.localCurrency && <span className="block">{d.paidToday}</span>}</> : undefined },
    ...(b.toPay > 0 ? [{ label: d.toPayRow(b.toPayCount), value: m(b.toPay) }] : []),
  ];
  return <Statement label={t.shell.nav.budget.label} sentence={said.text} problem={said.over} note={firmnessLine(b.firm, pp)} rows={rows} />;
}

function Breakdown({ b, by, pp, filter, onFilter }: { b: B; by: By; pp: Fmt; filter: Filter; onFilter: (f: Filter) => void }) {
  const clear = useSwitch("clear-pages");
  const slices = by === "category" ? b.categorySlices : b.citySlices;
  const byKey = new Map(slices.map((s) => [s.key, s]));
  return (
    <>
      <HBars
        rows={slices.map((s) => ({ key: s.key, label: by === "category" ? catLabel(s.key) : s.key || t.money.budget.wholeTrip, value: s.local }))}
        fmt={pp}
        total={b.targetEst}
        selected={filter?.by === by ? filter.key : null}
        onSelect={(k) => {
          const off = filter?.by === by && filter.key === k;
          onFilter(off ? null : { by, key: k });
          if (!off) document.getElementById("costs")?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
        }}
        render={(k, scale) => <FirmBar split={byKey.get(k)!} fmt={pp} scale={scale} />}
      />
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <FirmLegend />
        {!clear && <span className="text-xs text-ink-3">{t.money.dash.tapToFilter}</span>}
      </div>
    </>
  );
}

/** Every in-target cost, grouped by category (biggest first), each row per person with the group amount under it. */
function CostList({ b, m, pp, filter }: { b: B; m: Fmt; pp: Fmt; filter: Filter }) {
  // zero lines are placeholders for something dropped or replaced (their notes say what)
  const inc = b.lines.filter((l) => !l.excluded && (l.cost !== 0 || l.est !== 0) && (!filter || (filter.by === "category" ? l.category : l.city) === filter.key));
  const order = [...b.categorySlices.map((s) => s.key), ...new Set(inc.map((l) => l.category))];
  const groups = [...new Set(order)].map((key) => ({ key, lines: inc.filter((l) => l.category === key) })).filter((g) => g.lines.length);
  const count = (
    <p role="status" className="sr-only">
      {t.explore.shown(inc.length)}
    </p>
  );
  if (!groups.length)
    return (
      <>
        {count}
        <EmptyState compact title={t.money.budget.noLines} />
      </>
    );
  return (
    <div className="-mx-4 -mb-4 divide-y divide-line border-t border-line sm:-mx-5 sm:-mb-5">
      {count}
      {groups.map((g) => (
        <CostGroup key={`${g.key}-${filter?.by ?? ""}-${filter?.key ?? ""}`} label={catLabel(g.key)} lines={g.lines} m={m} pp={pp} open={!!filter} />
      ))}
    </div>
  );
}

function CostGroup({ label, lines, m, pp, open }: { label: string; lines: Line[]; m: Fmt; pp: Fmt; open: boolean }) {
  const [isOpen, setOpen] = useState(open);
  const subtotal = lines.reduce((a, l) => a + l.cost, 0);
  const sorted = [...lines].sort((a, z) => z.cost - a.cost);
  return (
    <section>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setOpen((o) => !o)}
        className="press flex min-h-12 w-full flex-wrap items-center gap-x-2 px-4 py-1 text-left hover:bg-sunken sm:px-5"
      >
        <ChevronDown size={16} className={clsx("shrink-0 text-ink-3 transition-transform duration-(--motion-base)", isOpen && "rotate-180")} aria-hidden />
        <span className="min-w-0 flex-[1_1_7rem] text-sm font-semibold text-ink [overflow-wrap:anywhere]">
          {label} <span className="font-normal text-ink-3">· {lines.length}</span>
        </span>
        {/* Beside the name, or under it when both do not fit on a line (large text, roadmap D.18a). */}
        <span className="ml-auto shrink-0 text-sm font-semibold tabular-nums text-ink">{pp(subtotal)}</span>
      </button>
      {isOpen && (
        <ul className="divide-y divide-line border-t border-line bg-sunken/40">
          {sorted.map((l) => (
            <CostRow key={l.i} l={l} m={m} pp={pp} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Line 1: item · per person. Line 2: city · date · ▨ Estimate (or Booked / Quoted 3 Oct) · group amount. Tap for the notes. */
function CostRow({ l, m, pp }: { l: Line; m: Fmt; pp: Fmt }) {
  const [open, setOpen] = useState(false);
  const f = firmnessOf(l);
  const firm = l.partly && l.coverage
    ? l.unspecified && l.coverage.covered < l.coverage.of
      ? t.money.budget.coverageUnknown
      : l.coverage.covered < l.coverage.of
        ? t.money.budget.partlyBooked(l.coverage.covered, l.coverage.of)
        : l.balanceKind === "payLater"
          ? t.money.budget.payOnArrival
          : l.balanceKind === "known"
          ? t.money.budget.balanceOwing
          : l.balanceKind === "estimated"
            ? t.money.budget.balanceEstimated
            : t.money.budget.costMissing
    : f === "quoted" && l.quotedOn
      ? t.money.budget.quoted(fmtDate(l.quotedOn))
      : firmLabel(f);
  const where = [l.city, l.date && fmtDate(l.date)].filter(Boolean).join(" · ");
  const body = (
    <>
      <span className="flex flex-wrap items-start justify-between gap-x-3">
        <span className="min-w-0 flex-[1_1_8rem] text-sm leading-snug text-ink [overflow-wrap:anywhere]">{l.item}</span>
        <span className="ml-auto shrink-0 text-right text-sm font-semibold tabular-nums text-ink">{pp(l.cost)}</span>
      </span>
      <span className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-ink-3">
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {where && <span>{where} ·</span>}
          <span className="inline-flex items-center gap-1" title={l.quotedBy ? (f === "booked" ? t.money.budget.bookedBy(l.quotedBy) : t.money.budget.quoteFrom(l.quotedBy)) : undefined}>
            <FirmSwatch f={l.partly ? "booked" : f} className="size-2.5" />
            {firm}
          </span>
          {l.notes && <ChevronDown size={14} className={clsx("transition-transform duration-(--motion-base)", open && "rotate-180")} aria-hidden />}
        </span>
        <span className="tabular-nums">
          {t.money.dash.groupAmount(m(l.cost))}
          {l.partly && l.paid !== undefined && <> · {t.money.budget.paidPart(m(l.paid))}</>}
          {l.toPay !== undefined && <> · <span className="font-medium text-highlight">{t.money.budget.toPayPart(m(l.toPay))}</span></>}
          {f !== "estimate" && l.cost !== l.est && <> · {t.money.budget.est(m(l.est))}</>}
        </span>
      </span>
      {open && l.notes && <span className="mt-1.5 block text-xs leading-relaxed text-ink-2 [overflow-wrap:anywhere]">{l.notes}</span>}
    </>
  );
  return (
    <li>
      {l.notes ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="block w-full px-4 py-2.5 text-left hover:bg-sunken sm:px-5">
          {body}
        </button>
      ) : (
        <div className="px-4 py-2.5 sm:px-5">{body}</div>
      )}
    </li>
  );
}
