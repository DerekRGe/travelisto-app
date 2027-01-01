/** City hub (/destinations/:city): header, days here, everything we have (rows with Directions), a map, and the written guide. */
import clsx from "clsx";
import { BedDouble, CalendarDays, CloudSun, Compass, Navigation, ShoppingBag, Train, Utensils, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import type { Experience, Hotel, Place, Restaurant, Shop } from "@/shared/schema";
import { t } from "@/i18n";
import { OpenChanges, SuggestChangeButton } from "@/components/collab/SuggestChange";
import { DirectionsSheet, hasDirections } from "@/components/DirectionsSheet";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { TripMap, type MapPin } from "@/components/Map";
import { KIND_ICON, placeIcon } from "@/components/map/layers";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { StatusBadge } from "@/components/StatusBadge";
import { ItemState, itemState } from "@/components/ItemState";
import { TierBadge } from "@/components/explore/chips";
import { useMoney } from "@/lib/currency";
import { guideSlug, useCityItems } from "@/components/explore/cityData";
import { EXP_KINDS } from "@/components/explore/kinds";
import { KindFilter } from "@/components/explore/KindFilter";
import { useIsDesktop } from "@/components/explore/ViewToggle";
import { useContent, usePages } from "@/lib/content";
import { dayNumber, fmtDate, fmtDay } from "@/lib/dates";
import { byStatus, DAY_STATUS, isDecided, KIND_META, stayDates, useCities, type IndexedItem, type ItemKind } from "@/lib/items";
import { DocRoute, DocSkeleton } from "./DocPage";
import { hashId as readHashId } from "@/shared/safe-decode";
import { scrollBehavior } from "@/lib/motion";

type Section = "hotel" | "restaurant" | "experience" | "shop" | "place";
const SECTIONS: { id: Section; icon: LucideIcon; color: string }[] = [
  { id: "hotel", icon: BedDouble, color: KIND_META.hotel.pin },
  { id: "restaurant", icon: Utensils, color: KIND_META.restaurant.pin },
  { id: "experience", icon: Compass, color: KIND_META.experience.pin },
  { id: "shop", icon: ShoppingBag, color: KIND_META.shop.pin },
  { id: "place", icon: Train, color: KIND_META.transport.pin },
];
/** Section headings, looked up at render time (they follow the language). */
const sectionLabel = (s: Section) => {
  const w = t.explore.city;
  return { hotel: w.stay, restaurant: w.eat, experience: w.do, shop: w.shop, place: w.stations }[s];
};
/** The places of a section still in play: what its heading and its filter chip both count. */
const activeCount =(list: { status?: string }[]) => list.filter((i) => i.status !== "rejected").length;
const colorOf = (k: ItemKind) => SECTIONS.find((s) => s.id === k)?.color ?? KIND_META[k].pin;
/** "All hotels" link per section (none for places). */
const allRoute = (s: Section): string | undefined => {
  const w = t.explore.city;
  return { hotel: w.allHotels, restaurant: w.allFood, experience: w.allExperiences, shop: w.allShopping, place: undefined }[s];
};

export default function DestinationPage() {
  const { city = "" } = useParams();
  const cities = useCities();
  const { status, reload } = useContent();
  const c = cities.find((x) => x.slug === city);
  if (!c) return status === "ready" ? <DocRoute /> : status === "error" ? <LoadError onRetry={reload} className="mt-6" /> : <DocSkeleton />;
  return <CityHub key={c.slug} slug={c.slug} />;
}

function CityHub({ slug }: { slug: string }) {
  const cities = useCities();
  const c = cities.find((x) => x.slug === slug)!;
  const d = c.destination;
  const items = useCityItems(slug, true);
  const desktop = useIsDesktop();
  const [filter, setFilter] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Phones: the map sits in a Disclosure; "Show on map" opens it (remount with defaultOpen).
  const [mapOpen, setMapOpen] = useState(false);
  const [mapKey, setMapKey] = useState(0);
  const mapRef = useRef<HTMLDivElement>(null);

  const bySection = useMemo<Record<Section, IndexedItem[]>>(
    () => ({
      hotel: items.hotels,
      restaurant: items.food,
      experience: items.experiences,
      shop: items.shops,
      place: items.places,
    }),
    [items],
  );
  const total = Object.values(bySection).reduce((n, l) => n + l.length, 0);
  const shown = useMemo(() => SECTIONS.filter((s) => (!filter || filter === s.id) && bySection[s.id].length), [bySection, filter]);

  const pins = useMemo<MapPin[]>(
    () =>
      shown.flatMap((s) =>
        bySection[s.id]
          .filter((i) => i.lat != null && i.lng != null)
          .map((i) => ({
            id: i.id,
            lat: i.lat!,
            lng: i.lng!,
            label: i.name_en,
            labelLocal: i.name_local,
            kind: i.kind,
            icon: i.kind === "place" ? placeIcon((i.item as Place).kind) : KIND_ICON[i.kind],
            color: i.kind === "place" ? KIND_META.transport.pin : undefined,
            showLabel: i.status == null || isDecided(i.status),
            href: i.kind === "place" ? undefined : i.href,
            muted: i.status === "rejected",
          })),
      ),
    [shown, bySection],
  );

  // The chips count what their section's heading counts: the places still in play, not the rejected ones (W-F26).
  const options = SECTIONS.filter((s) => bySection[s.id].length).map((s) => ({ id: s.id, label: sectionLabel(s.id), color: s.color, count: activeCount(bySection[s.id]) }));

  const showOnMap = (id: string) => {
    setSelected(id);
    if (!desktop && !mapOpen) {
      setMapOpen(true);
      setMapKey((k) => k + 1);
    }
    setTimeout(() => mapRef.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() }), 60);
  };

  // Arriving from a link to one of this city's pins (/destinations/northgate#pl-lakeside, a stop's "Full details"):
  // select it on the map; desktop keeps the sticky map in view and scrolls to the row, phones open the map.
  const { hash } = useLocation();
  const hashId = readHashId(hash);
  const linked = hashId ? pins.find((p) => p.id === hashId) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the #hash (and the first load of content), not every render
  useEffect(() => {
    if (!linked) return;
    if (desktop) {
      setSelected(linked.id);
      setTimeout(() => document.getElementById(linked.id)?.scrollIntoView({ block: "center", behavior: scrollBehavior() }), 60);
    } else showOnMap(linked.id);
  }, [linked?.id]);

  const map =
    pins.length > 0 ? (
      <div ref={mapRef} className="scroll-mt-[calc(4.5rem+env(safe-area-inset-top))]">
        <TripMap
          pins={pins}
          selectedId={selected}
          onSelect={setSelected}
          // Phones pan with one finger and scroll past the map; the desktop panel leaves the wheel to the list beside it.
          gestures={desktop ? "cooperative" : "full"}
          className={desktop ? "h-[min(42rem,calc(100dvh-8rem))]" : "h-[min(20rem,60dvh)]"}
          ariaLabel={t.explore.city.mapOf(c.name_en)}
          maxZoom={16}
        />
      </div>
    ) : (
      <EmptyState compact title={t.explore.city.noPins} body={t.explore.collection.noLocations} />
    );

  return (
    <>
      <PageHeader
        zh={c.name_local}
        title={c.name_en}
        lede={d?.summary}
        actions={c.status && <StatusBadge status={c.status} size="sm" />}
        meta={
          <>
            {stayDates(c) && (
              <span className="inline-flex items-center gap-1">
                <CalendarDays size={14} aria-hidden /> {stayDates(c)}
              </span>
            )}
            {(c.nights ?? 0) > 0 && <span>{t.explore.destinations.nights(c.nights!)}</span>}
          </>
        }
      />

      {d && c.status && isDecided(c.status) && (
        <div className="-mt-2 mb-4 space-y-2 sm:-mt-4">
          <OpenChanges targetId={d.id} />
          <SuggestChangeButton scope="city" targetId={d.id} itemName={c.name_en} city={c.slug} name={t.explore.city.suggestChangeTo(c.name_en)} />
        </div>
      )}

      {d?.weather_note && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2">
          <CloudSun size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
          <span>
            <span className="font-medium text-ink">{t.explore.city.weather}</span>
            {d.weather_note}
          </span>
        </p>
      )}
      {c.status === "rejected" && d?.reason && (
        <p className="mb-4 rounded-xl bg-sunken px-4 py-3 text-sm">
          <span className="font-medium">{t.explore.city.whyNot}</span>
          {d.reason}
        </p>
      )}

      {items.days.length > 0 && <DaysStrip days={items.days} />}

      {total === 0 ? (
        <EmptyState title={t.explore.city.nothingPlannedIn(c.name_en)} body={t.explore.city.nothingPlannedBody} className="mb-8" />
      ) : (
        <>
          {options.length > 1 && (
            <div className="mb-3">
              <KindFilter options={options} value={filter} onChange={setFilter} label={t.explore.city.filterByType} />
            </div>
          )}
          <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start lg:gap-6">
            {desktop ? (
              <div className="lg:sticky lg:top-6 lg:order-2">{map}</div>
            ) : (
              <Disclosure key={mapKey} title={t.explore.city.showMap} variant="card" defaultOpen={mapOpen} onToggle={setMapOpen} className="mb-6">
                {map}
              </Disclosure>
            )}
            <div className="min-w-0 lg:order-1">
              {shown.map((s, i) => (
                <ItemSection key={s.id} section={s} list={bySection[s.id]} selected={selected} onShowOnMap={showOnMap} first={i === 0} />
              ))}
            </div>
          </div>
        </>
      )}

      <Guide slug={slug} name={c.name_en} />
    </>
  );
}

function DaysStrip({ days }: { days: { date: string; title: string; status: keyof typeof DAY_STATUS }[] }) {
  return (
    <section className="mb-6" aria-label={t.explore.city.daysHere}>
      <SectionTitle>{t.explore.city.daysHere}</SectionTitle>
      <div className="scroll-x -mx-4 flex gap-2 px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0">
        {days.map((day) => (
          <Link key={day.date} to={`/itinerary/${day.date}`} className="press card flex w-56 shrink-0 flex-col gap-1 p-3 transition-[border-color] duration-(--motion-fast) hover:border-line-strong">
            <span className="flex items-center justify-between gap-2 text-xs font-semibold text-ink-3">
              <span>
                {t.common.dates.dayN(dayNumber(day.date))} · {fmtDay(day.date)}
              </span>
              <span className="rounded-full px-1.5 py-0.5 text-xs" style={{ color: DAY_STATUS[day.status].tone, background: DAY_STATUS[day.status].soft }}>
                {t.common.status[day.status] ?? day.status}
              </span>
            </span>
            <span className="line-clamp-2 text-sm leading-snug font-medium text-ink">{day.title}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function meta(i: IndexedItem, local: (v?: string) => string | undefined): string {
  const it = i.item;
  switch (i.kind) {
    case "hotel": {
      const h = it as Hotel;
      return [h.area, h.est_local_night && t.explore.city.perNight(local(h.est_local_night) ?? "")].filter(Boolean).join(" · ");
    }
    case "restaurant": {
      const r = it as Restaurant;
      return [r.cuisine, local(r.price_local_pp) && t.explore.city.perPerson(local(r.price_local_pp) ?? ""), r.date && fmtDate(r.date)].filter(Boolean).join(" · ");
    }
    case "experience": {
      const e = it as Experience;
      return [EXP_KINDS[e.kind]?.one, e.date && fmtDate(e.date), e.needs_booking === "yes" && t.explore.city.needsBooking].filter(Boolean).join(" · ");
    }
    case "shop": {
      const s = it as Shop;
      return [s.what, s.date && fmtDate(s.date)].filter(Boolean).join(" · ");
    }
    default:
      // A place: its kind (station, airport…), translated when we know it.
      const k = (it as { kind?: string }).kind ?? "";
      return t.explore.placeKinds[k] ?? k;
  }
}

function ItemSection({
  section,
  list,
  selected,
  onShowOnMap,
  first,
}: {
  section: (typeof SECTIONS)[number];
  list: IndexedItem[];
  selected: string | null;
  onShowOnMap: (id: string) => void;
  first: boolean;
}) {
  const sorted = [...list].sort((a, b) => (a.status && b.status ? byStatus({ status: a.status }, { status: b.status }) : 0));
  const active = sorted.filter((i) => i.status !== "rejected");
  const rejected = sorted.filter((i) => i.status === "rejected");
  const Icon = section.icon;
  return (
    <section className={clsx(!first && "mt-8")}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-display text-xl font-medium text-ink">
          <span className="grid size-7 place-items-center rounded-lg text-white" style={{ background: section.color }}>
            <Icon size={16} aria-hidden />
          </span>
          {sectionLabel(section.id)}
          <span className="text-sm font-normal text-ink-3 tabular-nums">{activeCount(list)}</span>
        </h2>
        {allRoute(section.id) && (
          <Link to={KIND_META[section.id as ItemKind].route} className="hit -my-1 inline-block py-1 text-sm text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink">
            {allRoute(section.id)}
          </Link>
        )}
      </div>
      {active.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-sm text-ink-3">{t.explore.city.nothingActive}</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-card">
          {active.map((i) => (
            <Row key={i.id} i={i} selected={selected === i.id} onShowOnMap={onShowOnMap} />
          ))}
        </ul>
      )}
      {rejected.length > 0 && (
        <Disclosure title={t.explore.collection.showRejected} count={rejected.length} className="mt-1">
          <ul className="divide-y divide-line rounded-2xl border border-line is-dimmed">
            {rejected.map((i) => (
              <Row key={i.id} i={i} selected={selected === i.id} onShowOnMap={onShowOnMap} />
            ))}
          </ul>
        </Disclosure>
      )}
    </section>
  );
}

function Row({ i, selected, onShowOnMap }: { i: IndexedItem; selected: boolean; onShowOnMap: (id: string) => void }) {
  const [directions, setDirections] = useState(false);
  const r = i.item as { tier?: Restaurant["tier"]; reason?: string; address_local?: string };
  const money = useMoney();
  const m = meta(i, money.text);
  const place = { name_en: i.name_en, name_local: i.name_local, address_local: r.address_local, lat: i.lat, lng: i.lng };
  return (
    <li id={i.kind === "place" ? i.id : undefined} className={clsx("flex items-start gap-3 py-3 pr-2 pl-3.5 transition-colors duration-(--motion-fast) first:rounded-t-2xl last:rounded-b-2xl", selected && "bg-sunken")}>
      <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: colorOf(i.kind) }} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {i.kind === "place" ? (
            i.lat != null ? (
              <button
                type="button"
                onClick={() => onShowOnMap(i.id)}
                className="hit -my-1 py-1 text-left font-medium text-ink underline decoration-transparent underline-offset-4 hover:decoration-accent"
                aria-label={t.explore.city.showOnMap(i.name_en)}
              >
                {i.name_en}
              </button>
            ) : (
              <span className="font-medium text-ink">{i.name_en}</span>
            )
          ) : (
            <Link to={i.href} className="hit -my-1 py-1 font-medium text-ink underline decoration-transparent underline-offset-4 hover:decoration-accent">
              {i.name_en}
            </Link>
          )}
          {r.tier && <TierBadge tier={r.tier} />}
          {i.status && isDecided(i.status) && <ItemState state={itemState(i.status)} />}
        </div>
        {m && <p className="mt-0.5 text-meta leading-snug text-ink-3 [overflow-wrap:anywhere]">{m}</p>}
        {i.status === "rejected" && r.reason && <p className="mt-1 text-meta text-ink-2">
            {t.explore.city.whyNot}
            {r.reason}
          </p>}
      </div>
      {hasDirections(place) && (
        // Its word at every width (W-F19): a paper plane alone told a relative nothing.
        <button type="button" onClick={() => setDirections(true)} className="btn btn-ghost btn-sm -my-1 shrink-0 self-center text-ink-2">
          <Navigation size={14} aria-hidden />
          <span aria-hidden>{t.map.directions}</span>
          <span className="sr-only">{t.explore.city.directionsTo(i.name_en)}</span>
        </button>
      )}
      {directions && <DirectionsSheet open={directions} onClose={() => setDirections(false)} place={place} onShowOnMap={i.lat != null ? () => onShowOnMap(i.id) : undefined} />}
    </li>
  );
}

function Guide({ slug, name }: { slug: string; name: string }) {
  const { bySlug, status, reload } = usePages();
  const page = bySlug.get(guideSlug(slug));
  if (!page && status === "error") return <LoadError compact onRetry={reload} message={t.explore.city.guideLoadError} className="mt-10" />;
  if (!page && status !== "ready") return <Skeleton className="mt-10 h-11" />;
  if (!page)
    return (
      <div className="mt-10">
        <SectionTitle>{t.explore.destinations.cityGuide}</SectionTitle>
        <EmptyState compact title={t.explore.city.noGuide(name)} body={t.explore.city.noGuideBody} />
      </div>
    );
  return (
    <Disclosure title={t.explore.city.readGuide} variant="card" className="mt-10">
      <div className="max-w-3xl">
        <DocContent html={page.html} />
      </div>
    </Disclosure>
  );
}
