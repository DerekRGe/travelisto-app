/** /transport: "sales open soon", then every leg by date (the chosen leg with its alternatives under it). Route map on demand.
 * Price quotes: the chosen leg gets the full PriceBlock; alternatives and undecided options a compact price line. */
import clsx from "clsx";
import { TrainFront } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { TransportLeg } from "@/shared/schema";
import { CardGrid } from "@/components/CardGrid";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { LoadError } from "@/components/LoadError";
import { TripMap, type MapLine, type MapPin } from "@/components/Map";
import { SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { ViewToggle, type View } from "@/components/explore/ViewToggle";
import { LEG_COLOR, LegCard } from "@/components/transport/legs";
import { useContent } from "@/lib/content";
import { daysBetween, dayNumber, fmtDate, fmtDay } from "@/lib/dates";
import { arc, inCountry, type LngLat } from "@/lib/geo";
import {
  citySlug,
  cityName,
  isBooked,
  isDecided,
  legName,
  useCities,
  type City,
} from "@/lib/items";
import { useToday } from "@/lib/trip";
import { t } from "@/i18n";
import { hashId as readHashId } from "@/shared/safe-decode";
import { scrollBehavior } from "@/lib/motion";

const byTime = (a: TransportLeg, b: TransportLeg) =>
  a.date.localeCompare(b.date) ||
  (a.depart_time ?? "").localeCompare(b.depart_time ?? "");

function endpoint(
  leg: TransportLeg,
  side: "from" | "to",
  cities: City[],
): { lat: number; lng: number; slug: string } | undefined {
  const slug = citySlug(leg[`${side}_city`]);
  const c = cities.find((x) => x.slug === slug);
  const lat = c?.lat ?? leg[`${side}_lat`];
  const lng = c?.lng ?? leg[`${side}_lng`];
  return lat != null && lng != null ? { lat, lng, slug } : undefined;
}

/** Legs that answer the same question (same day, same trip, same people): the chosen one plus its alternatives. */
interface Slot {
  key: string;
  main: TransportLeg[];
  alternatives: TransportLeg[];
}

export default function TransportPage() {
  const { data, status, reload } = useContent();
  const cities = useCities();
  const today = useToday();
  const [view, setView] = useState<View>("list");
  const { hash } = useLocation();
  const navigate = useNavigate();

  const all = useMemo(() => [...(data?.transport ?? [])].sort(byTime), [data]);
  const live = useMemo(() => all.filter((l) => l.status !== "rejected"), [all]);
  const rejected = useMemo(
    () => all.filter((l) => l.status === "rejected"),
    [all],
  );

  const days = useMemo(() => {
    const byDate = new Map<string, Map<string, TransportLeg[]>>();
    for (const l of live) {
      const key = `${citySlug(l.from_city)}>${citySlug(l.to_city)}|${l.travelers.toLowerCase().replace(/\s+/g, "")}`;
      const d = byDate.get(l.date) ?? new Map<string, TransportLeg[]>();
      d.set(key, [...(d.get(key) ?? []), l]);
      byDate.set(l.date, d);
    }
    return [...byDate.entries()].map(([date, slots]) => ({
      date,
      slots: [...slots.entries()].map(([key, legs]): Slot => {
        const decided = legs.filter((l) => isDecided(l.status));
        return decided.length
          ? {
              key,
              main: decided,
              alternatives: legs.filter((l) => !isDecided(l.status)),
            }
          : { key, main: legs, alternatives: [] };
      }),
    }));
  }, [live]);

  // A link to one leg (/transport#tr-bj-xa-hsr, a stop's "Full details", Sales open soon): show the list,
  // open that leg's day (or the rejected list), then scroll to the leg and highlight it.
  const hashId = readHashId(hash);
  const linked = hashId ? all.find((l) => l.id === hashId) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the #hash (and the first load of content), not every render
  useEffect(() => {
    if (!linked) return;
    setView("list");
    setTimeout(() => document.getElementById(linked.id)?.scrollIntoView({ block: "start", behavior: scrollBehavior() }), 60);
  }, [linked?.id]);

  // Legs still to buy with a sale date: upcoming first, then "on sale now" for chosen legs.
  const sales = useMemo(() => {
    const out: { leg: TransportLeg; n: number }[] = [];
    for (const l of live) {
      if (!l.on_sale || isBooked(l.status))
        continue;
      const n = daysBetween(today, l.on_sale);
      if (n > 0 || (isDecided(l.status) && daysBetween(today, l.date) >= 0))
        out.push({ leg: l, n });
    }
    return out.sort((a, b) => a.leg.on_sale!.localeCompare(b.leg.on_sale!));
  }, [live, today]);

  const { pins, lines, hidden, kinds } = useMemo(() => {
    const pinMap = new Map<string, MapPin>();
    const lines: MapLine[] = [];
    const kinds = new Set<TransportLeg["kind"]>();
    let hidden = 0;
    if (view !== "map") return { pins: [], lines, hidden, kinds };
    // A car hire with drives in it (`part_of`) isn't a journey of its own: its drives are drawn instead.
    const hires = new Set(live.flatMap((l) => (l.part_of ? [l.part_of] : [])));
    live.forEach((l, i) => {
      if (l.from_city === l.to_city || hires.has(l.id)) return;
      const a = endpoint(l, "from", cities);
      const b = endpoint(l, "to", cities);
      if (!a || !b) return;
      if (!inCountry(a.lat, a.lng) || !inCountry(b.lat, b.lng))
        return void hidden++;
      for (const p of [a, b])
        if (!pinMap.has(p.slug)) {
          const n = cityName(cities, p.slug);
          pinMap.set(p.slug, {
            id: p.slug,
            itemId: `dest-${p.slug}`,
            lat: p.lat,
            lng: p.lng,
            label: n.en,
            labelLocal: n.zh,
            showLabel: true,
            // A city: named at every zoom (the map stays zoomed out on the whole country).
            kind: "destination",
            color: "var(--ink)",
            href: `/destinations/${p.slug}`,
          });
        }
      const flight = l.kind === "flight";
      kinds.add(l.kind);
      lines.push({
        id: l.id,
        coordinates: arc(
          [a.lng, a.lat] as LngLat,
          [b.lng, b.lat] as LngLat,
          flight ? (i % 2 ? 0.2 : -0.2) : 0.03,
        ),
        dashed: !isDecided(l.status),
        color: LEG_COLOR[l.kind],
        width: flight ? 3 : 2.5,
      });
    });
    return { pins: [...pinMap.values()], lines, hidden, kinds };
  }, [live, cities, view]);

  const body = () => {
    if (!data && status === "error") return <LoadError onRetry={reload} />;
    if (!data) return <SkeletonList rows={5} rowClassName="h-28" />;
    if (all.length === 0)
      return (
        <EmptyState
          title={t.transport.noLegs}
          body={t.transport.noLegsBody}
        />
      );
    return (
      <>
        {sales.length > 0 && (
          <SalesSoon sales={sales} onPick={(id) => navigate({ hash: id }, { replace: true, preventScrollReset: true })} />
        )}

        <SectionTitle aside={<ViewToggle value={view} onChange={setView} />}>
          {t.transport.byDate}
        </SectionTitle>

        {view === "map" ? (
          pins.length > 0 ? (
            <div>
              <TripMap
                pins={pins}
                lines={lines}
                animateLines={false}
                ariaLabel={t.transport.mapLabel}
                maxZoom={7}
                gestures="full"
                className="h-[60dvh] min-h-60"
              />
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
                {[...kinds].map((k) => (
                  <Legend key={k} color={LEG_COLOR[k]} label={t.transport.kinds[k] ?? k} />
                ))}
                <Legend color="var(--ink-3)" label={t.transport.notDecided} dashed />
                {hidden > 0 && (
                  <li className="text-ink-3">
                    {t.transport.hiddenLegs(hidden)}
                  </li>
                )}
              </ul>
            </div>
          ) : (
            <EmptyState
              compact
              title={t.transport.nothingToMap}
              body={t.transport.nothingToMapBody}
            />
          )
        ) : (
          // The Explore lists' pattern (W-F18, W-F21): a heading per day, the chosen leg, its other options folded under it,
          // and "Show rejected" at the end. Every day is open: a closed day hid its legs behind one more tap.
          <div className="space-y-6 sm:space-y-8">
            {days.map(({ date, slots }) => (
              <section key={date} aria-label={fmtDay(date)}>
                <h3 className="mb-1.5 flex flex-wrap items-baseline gap-x-2 font-display text-lead leading-6 font-medium text-ink sm:mb-2">
                  {fmtDay(date)}
                  {dayNumber(date) >= 1 && <span className="font-sans text-sm font-normal text-ink-3">{t.common.dates.dayN(dayNumber(date))}</span>}
                </h3>
                <div className="space-y-3">
                  {slots.map((s) => (
                    <SlotView key={s.key} slot={s} today={today} linkedId={linked?.id} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {view === "list" && rejected.length > 0 && (
          <Disclosure
            key={linked?.status === "rejected" ? linked.id : "rejected"}
            defaultOpen={linked?.status === "rejected"}
            title={t.transport.showRejected}
            count={rejected.length}
            className="mt-8"
          >
            <CardGrid single gap="gap-3">
              {rejected.map((l) => (
                <LegCard
                  key={l.id}
                  leg={l}
                  today={today}
                  showStatus={false}
                  bookable={false}
                  price="compact"
                  className={clsx(l.id === linked?.id && LINKED)}
                />
              ))}
            </CardGrid>
          </Disclosure>
        )}
      </>
    );
  };

  return (
    <FeatureScaffold
      group="transport"
      phoneLede="hide"
      about={t.transport.lede}
    >
      {body()}
    </FeatureScaffold>
  );
}

/** The leg a link pointed at. */
const LINKED = "ring-2 ring-accent/55";

function SlotView({ slot, today, linkedId }: { slot: Slot; today: string; linkedId?: string }) {
  const undecided =
    slot.alternatives.length === 0 &&
    slot.main.length > 1 &&
    !slot.main.some((l) => isDecided(l.status));
  const linkedAlt = !!linkedId && slot.alternatives.some((l) => l.id === linkedId);
  return (
    <div className="min-w-0">
      {undecided && (
        <p className="mb-1.5 text-xs font-medium text-ink-3">
          {t.transport.undecidedOptions(slot.main.length)}
        </p>
      )}
      <CardGrid gap="gap-3" single>
        {slot.main.map((l) => (
          <LegCard
            key={l.id}
            leg={l}
            today={today}
            showStatus={isDecided(l.status)}
            bookable={undecided ? false : undefined}
            price={undecided ? "compact" : "full"}
            className={clsx(l.id === linkedId && LINKED)}
          />
        ))}
      </CardGrid>
      {slot.alternatives.length > 0 && (
        <Disclosure key={linkedAlt ? `f-${linkedId}` : "d"} defaultOpen={linkedAlt} title={t.explore.collection.otherOptions} count={slot.alternatives.length} className="mt-1">
          <CardGrid gap="gap-3" single>
            {slot.alternatives.map((l) => (
              <LegCard
                key={l.id}
                leg={l}
                today={today}
                showStatus={false}
                bookable={false}
                price="compact"
                className={clsx(l.id === linkedId && LINKED)}
              />
            ))}
          </CardGrid>
        </Disclosure>
      )}
    </div>
  );
}

function SalesSoon({
  sales,
  onPick,
}: {
  sales: { leg: TransportLeg; n: number }[];
  onPick: (id: string) => void;
}) {
  return (
    <section className="card mb-2 p-4" aria-labelledby="sales-soon">
      <h2
        id="sales-soon"
        className="flex items-center gap-2 font-display text-lg font-medium text-ink"
      >
        <TrainFront size={18} className="text-highlight" aria-hidden />
        {t.transport.salesSoon}
      </h2>
      <ul className="mt-2 divide-y divide-line">
        {sales.map(({ leg, n }) => (
          <li key={leg.id}>
            <a
              href={`#${leg.id}`}
              onClick={(e) => {
                e.preventDefault();
                onPick(leg.id);
              }}
              className="press flex min-h-11 items-center gap-3 py-2 text-sm"
            >
              <span className="w-16 shrink-0 font-semibold tabular-nums text-ink">
                {fmtDate(leg.on_sale)}
              </span>
              <span className="min-w-0 flex-1 text-ink-2">
                {legName(leg)}
                {!isDecided(leg.status) && (
                  <span className="text-ink-3"> · {t.transport.option}</span>
                )}
              </span>
              <span
                className={clsx(
                  "shrink-0 text-xs font-medium",
                  n > 0 ? "text-ink-3" : "text-positive",
                )}
              >
                {n > 0 ? t.transport.inDays(n) : t.transport.onSaleNow}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Legend({
  color,
  label,
  dashed,
}: {
  color: string;
  label: string;
  dashed?: boolean;
}) {
  return (
    <li className="flex items-center gap-1.5">
      <span
        className="w-6 border-t-[3px]"
        style={{
          borderColor: color,
          borderTopStyle: dashed ? "dashed" : "solid",
        }}
        aria-hidden
      />
      {label}
    </li>
  );
}
