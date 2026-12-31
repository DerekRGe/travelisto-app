import clsx from "clsx";
import { ArrowRight, BedDouble, CloudSun, Compass, ShoppingBag, Utensils } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { CardGrid } from "@/components/CardGrid";
import { ItemCard } from "@/components/ItemCard";
import { TripMap, type MapLine, type MapPin } from "@/components/Map";
import { LoadError } from "@/components/LoadError";
import { SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { splitLanes } from "@/components/StatusTabs";
import { live, useCityItems } from "@/components/explore/cityData";
import { useIsDesktop } from "@/components/explore/ViewToggle";
import { useContent } from "@/lib/content";
import { useVoteOrder } from "@/lib/voteRank";
import { cityName, destSlug, isDecided, type City, routeCities, stayDates, useCities } from "@/lib/items";
import { useTripJourney } from "@/lib/trip-journey";

export default function DestinationsPage() {
  const { data, status, reload } = useContent();
  const cities = useCities();
  const desktop = useIsDesktop();
  const [selected, setSelected] = useState<string | null>(null);
  const dests = data?.destinations ?? [];
  const route = useMemo(() => routeCities(cities), [cities]);
  const also = useMemo(() => cities.filter((c) => c.destination && c.order == null && c.status && isDecided(c.status)), [cities]);
  // Everything not on the route: open candidates first (the group's favourites first, lib/voteRank.ts), then the ones we ruled out.
  const byVotes = useVoteOrder();
  const others = useMemo(() => {
    const s = splitLanes(dests);
    return [...(byVotes ? [...s.options].sort(byVotes) : s.options), ...s.rejected];
  }, [dests, byVotes]);

  // The whole trip (lib/trip-journey.ts): numbered pins where we sleep, small named dots where we pass through, one
  // journey line (the flight dashed); then any chosen city the days don't visit yet.
  const journey = useTripJourney();
  const onJourney = useMemo(() => new Set([...journey.sleeps, ...journey.passes].map((p) => p.slug)), [journey]);
  const pins = useMemo<MapPin[]>(
    () => [
      ...journey.sleeps.map((p) => ({
        id: `dest-${p.slug}`,
        lat: p.lat,
        lng: p.lng,
        label: p.name,
        kind: "destination" as const,
        number: p.sleep!.number,
        showLabel: true,
        labelPriority: 1 + p.sleep!.number / 100,
        href: `/destinations/${p.slug}`,
      })),
      ...journey.passes.map((p, i) => ({
        id: `dest-${p.slug}`,
        lat: p.lat,
        lng: p.lng,
        label: p.name,
        kind: "destination" as const,
        size: "sm" as const,
        color: "var(--accent)",
        showLabel: true,
        labelPriority: 2 + i / 100,
        ...(cities.some((c) => c.slug === p.slug && c.destination) ? { href: `/destinations/${p.slug}` } : {}),
      })),
      // Before there are day files: the route's cities, numbered in order.
      ...(onJourney.size ? [] : route).map((c) => ({
        id: `dest-${c.slug}`,
        lat: c.lat!,
        lng: c.lng!,
        label: c.name_en,
        labelLocal: c.name_local,
        kind: "destination" as const,
        number: c.order,
        showLabel: true,
        href: `/destinations/${c.slug}`,
      })),
      ...also.filter((c) => c.lat != null && !onJourney.has(c.slug)).map((c) => ({
        id: `dest-${c.slug}`,
        lat: c.lat!,
        lng: c.lng!,
        label: c.name_en,
        labelLocal: c.name_local,
        sublabel: c.destination?.day_trip_from ? t.explore.destinations.dayTrip : t.explore.destinations.gateway,
        kind: "destination" as const,
        color: "var(--positive)",
        showLabel: true,
        href: `/destinations/${c.slug}`,
      })),
    ],
    [journey, onJourney, route, also, cities],
  );
  const lines = useMemo<MapLine[]>(() => {
    if (journey.paths.length) return journey.paths.map((p) => ({ id: p.id, coordinates: p.points, dashed: p.mode === "flight", width: p.mode === "flight" ? 2 : 2.5 }));
    return route.length > 1 ? [{ id: "route", coordinates: route.map((c) => [c.lng!, c.lat!] as [number, number]) }] : [];
  }, [journey, route]);

  if (!data) {
    return <FeatureScaffold group="destinations">{status === "error" ? <LoadError onRetry={reload} /> : <SkeletonList rows={4} rowClassName="h-40" />}</FeatureScaffold>;
  }
  if (!dests.length) {
    return (
      <FeatureScaffold group="destinations">
        <EmptyState title={t.explore.destinations.noCities} body={t.explore.destinations.noCitiesBody} />
      </FeatureScaffold>
    );
  }

  const routeMap = (className: string) =>
    pins.length > 0 && <TripMap pins={pins} lines={lines} animateLines selectedId={selected} onSelect={setSelected} className={className} ariaLabel={t.explore.destinations.routeMap} basemapPlaces={false} />;

  return (
    <FeatureScaffold group="destinations" about={t.explore.destinations.lede}>
      {/* Desktop: the route map leads. Phones: it waits behind "Show route map" (no tiles over roaming data until asked). */}
      {desktop && routeMap("mb-8 h-[26rem]")}

      <SectionTitle>{t.explore.destinations.theRoute}</SectionTitle>
      {route.length === 0 ? (
        <EmptyState compact title={t.explore.destinations.noRoute} body={t.explore.destinations.noRouteBody} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 md:gap-4">
          {route.map((c) => (
            <CityCard key={c.slug} city={c} active={selected === `dest-${c.slug}`} />
          ))}
        </div>
      )}

      {also.length > 0 && (
        <>
          <SectionTitle>{t.explore.destinations.alongTheWay}</SectionTitle>
          <div className="grid gap-3 md:grid-cols-2 md:gap-4">
            {also.map((c) => (
              <CityCard key={c.slug} city={c} tag={c.destination?.day_trip_from ? t.explore.destinations.dayTripFrom(cityName(cities, c.destination.day_trip_from).en) : t.explore.destinations.arrivalHub} />
            ))}
          </div>
        </>
      )}

      {!desktop && pins.length > 0 && (
        <Disclosure title={t.explore.destinations.showRouteMap} variant="card" className="mt-6">
          {routeMap("h-80")}
        </Disclosure>
      )}

      {others.length > 0 && (
        <Disclosure title={t.explore.destinations.otherCities} count={others.length} className="mt-8">
          <CardGrid>
            {others.map((d) => (
              <ItemCard
                key={d.id}
                item={d}
                kind="destination"
                status="always"
                href={`/destinations/${destSlug(d)}`}
                hrefLabel={t.explore.destinations.cityPage}
                facts={[{ label: t.explore.destinations.weather, value: d.weather_note, wide: true }]}
              >
                {d.summary}
              </ItemCard>
            ))}
          </CardGrid>
        </Disclosure>
      )}
    </FeatureScaffold>
  );
}

function CityCard({ city, tag, active }: { city: City; tag?: string; active?: boolean }) {
  const d = city.destination!;
  // From the day files (src/shared/stays.ts): every stay, or the days of a visit without a night.
  const dates = stayDates(city);
  const nights = city.nights ?? 0;
  const items = useCityItems(city.slug);
  const counts = [
    { icon: BedDouble, label: t.explore.destinations.hotels, n: live(items.hotels).length, to: `/hotels?city=${city.slug}` },
    { icon: Utensils, label: t.explore.destinations.food, n: live(items.food).length, to: `/food?city=${city.slug}` },
    { icon: Compass, label: t.explore.destinations.do, n: live(items.experiences).length, to: `/experiences?city=${city.slug}` },
    { icon: ShoppingBag, label: t.explore.destinations.shop, n: live(items.shops).length, to: `/shopping?city=${city.slug}` },
  ].filter((c) => c.n > 0);
  // Phones: a compact card (stop, city, dates · nights, then the count chips). Weather and the summary
  // live on the city page; from md up there's room for them here too.
  return (
    <article className={clsx("card relative flex flex-col gap-3 p-4 transition-[border-color,box-shadow] duration-(--motion-base) sm:p-5", active ? "border-accent/60 shadow-float" : "shadow-card")}>
      <div className="flex items-center gap-3">
        {city.order != null && (
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent font-display text-copy font-semibold text-on-accent md:size-9 md:text-base" aria-label={t.explore.destinations.stop(city.order)}>
            {city.order}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h3 className="[overflow-wrap:anywhere] font-display text-lg leading-tight font-medium text-ink md:text-xl">
            <Link to={`/destinations/${city.slug}`} className="hit -my-1 inline-block py-1 underline decoration-transparent underline-offset-4 transition-colors hover:decoration-accent">
              {city.name_en}
            </Link>
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-2">
            {(dates || nights > 0) && (
              <span className="tabular-nums">
                {dates}
                {dates && nights > 0 && <span className="text-ink-3"> · </span>}
                {nights > 0 && t.explore.destinations.nights(nights)}
              </span>
            )}
            {tag && <span className="rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-ink-2">{tag}</span>}
          </div>
        </div>
        <Link to={`/destinations/${city.slug}`} className="btn btn-ghost btn-sm shrink-0" aria-label={t.explore.destinations.cityGuideFor(city.name_en)}>
          {t.explore.destinations.cityGuide} <ArrowRight size={14} />
        </Link>
      </div>
      {d.weather_note && (
        <p className="hidden items-start gap-1.5 text-meta text-ink-2 md:flex">
          <CloudSun size={14} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          {d.weather_note}
        </p>
      )}
      {d.summary && <p className="hidden text-sm leading-relaxed text-ink-2 md:line-clamp-3">{d.summary}</p>}
      <div className="mt-auto flex flex-wrap gap-1.5">
        {counts.map((c) => (
          <Link key={c.label} to={c.to} className="press hit inline-flex h-9 items-center gap-1.5 rounded-full bg-sunken px-3 text-meta text-ink-2 hover:text-ink">
            <c.icon size={14} aria-hidden /> {c.label} <span className="tabular-nums text-ink-3">{c.n}</span>
          </Link>
        ))}
        {counts.length === 0 && <span className="text-meta text-ink-3">{t.explore.destinations.nothingPlanned}</span>}
      </div>
    </article>
  );
}
