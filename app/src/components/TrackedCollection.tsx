import { useSwitch } from "@/lib/switches";
import { Check } from "lucide-react";
import { ItemState } from "./ItemState";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { citySlug, groupByCity, isBooked, KIND_META, useCities, type ItemKind } from "@/lib/items";
import { useCityFilter } from "./CityFilter";
import { Disclosure } from "./Disclosure";
import { EmptyState } from "./EmptyState";
import type { Tone } from "./IconTile";
import { ItemCard, type CardItem, type Fact } from "./ItemCard";
import { ItemSheet } from "./ItemSheet";
import { LoadError } from "./LoadError";
import { TripMap, type MapPin } from "./Map";
import { KIND_ICON } from "./map/layers";
import { CardGrid } from "./CardGrid";
import { SkeletonList } from "./Skeleton";
import { laneOf, splitLanes } from "./StatusTabs";
import { ActiveFilters, FilterButton, FilterSheet, MapButton, type FilterSection } from "./explore/FilterSheet";
import type { View } from "./explore/ViewToggle";
import { hashId as readHashId } from "@/shared/safe-decode";
import { fmtDate } from "@/lib/dates";
import { scrollBehavior } from "@/lib/motion";
import { useBallots } from "@/lib/ballots";
import { usePeople } from "@/lib/people";
import { thenBy, useVoteOrder } from "@/lib/voteRank";
import { markExploreSeen, useExploreVisit } from "@/lib/explore-new";
import { DISCOVER_ITEM_KINDS, type DiscoverItemKind } from "@/shared/trip-sources";
import { NewMark } from "./explore/NewMark";
import { BallotHeader } from "./collab/Ballot";

/**
 * An extra filter in the filter sheet (Experiences' Type, Food's Tier), kept in ?<param>=.
 * Options with nothing behind them are hidden.
 */
export interface Facet<T> {
  param: string;
  /** Section title in the sheet: "Type", "Tier". */
  label: string;
  options: { id: string; label: string; icon?: ReactNode }[];
  match: (item: T, value: string) => boolean;
}

const STICKY =
  "sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] z-20 -mx-4 bg-paper/90 px-4 py-2 backdrop-blur-md sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:bg-transparent lg:px-0 lg:backdrop-blur-none";


/**
 * The shared Explore list, the one list pattern of Food, Hotels, Experiences and Shopping (roadmap D.11, W-F18): learn
 * one and you know the others.
 *
 * One sticky bar: "2 of 5 cities chosen" on the left, then Filter (with the active count) and Map, each with its word.
 * Filter opens a small sheet: City (with "Northgate ✓ · Westfield 8 to decide"), then any `facets` (Type, Tier). Picks
 * apply at once (URL state: ?city=, ?kind=…); the active ones show as removable chips under the bar.
 *
 * Under it, one column: a heading per city in route order (a city slept in twice, apart, can be one heading per stay:
 * `split`), and under each heading the chosen items, then the rest behind "Other options (n)" (shown open while nothing
 * is chosen there). Rejected items sit in one "Show rejected (n)" at the bottom.
 *
 * Order: the options in each city put the group's favourites first (lib/voteRank.ts: more ★, then more 👍 − 👎,
 * then the page's `sort`), re-sorted as soon as anyone reacts; chosen and booked items keep the page's `sort` and
 * come first in their city; rejected ones sit in "Show rejected". Cards carry no
 * buttons: the reactions are in the sheet, the card shows the tally.
 *
 * Tapping a card opens its detail sheet (ItemSheet: bottom sheet on phones,
 * right-hand panel on laptops) with ‹ › to step through the visible list. The
 * open item lives in the URL hash: opening pushes /food#<id> (so Back closes
 * the sheet), stepping replaces it, closing goes back. Deep links (/food#<id>
 * from search, the map page, Home…) clear a filter that would hide it, open "Other
 * options" or "Show rejected" around it, open the sheet and scroll the card into view.
 *
 * The ballot view (?ballot=<id>, deep-linked from Home and the hub): only that ballot's options, under its question,
 * close date and result, with Show all back to the whole list (post-trip UX review U12).
 *
 * The map button (default off, ?view=map) mounts the map only on demand.
 * Tapping a pin selects it; "See details" switches back to the list and opens
 * the sheet. "Show on map" in a sheet does the reverse.
 *
 *   <TrackedCollection
 *     items={data.restaurants}
 *     kind="restaurant"
 *     icon={(r) => ({ icon: Star, tone: "red" })}
 *     metric={(r) => r.price_local_pp && `€${r.price_local_pp} pp`}
 *     when={(r) => r.date && fmtDate(r.date)}
 *     badge={(r) => <TierBadge tier={r.tier} />}
 *     facts={(r) => [{ label: "Cuisine", value: r.cuisine }]}
 *     body={(r) => r.notes}
 *   />
 */
export function TrackedCollection<T extends CardItem>({
  items,
  kind,
  facts,
  body,
  actions,
  subtitle,
  when,
  badge,
  icon,
  metric,
  getCity = (x) => x.city,
  map = true,
  emptyHint,
  sort,
  href,
  split,
  facets = [],
  beforeList,
}: {
  href?: (item: T) => string | undefined;
  items: T[];
  kind: ItemKind;
  facts?: (item: T) => Fact[];
  body?: (item: T) => ReactNode;
  /** Extra buttons for the sheet's action row (Photos, Michelin Guide). */
  actions?: (item: T) => ReactNode;
  /** Line 2: the type ("Sichuan", "Sight · 3h"). */
  subtitle?: (item: T) => ReactNode;
  /** Line 2: a date, when the metric is a price. */
  when?: (item: T) => ReactNode;
  /** At most one badge on the card face: warning > urgent booking > tier. */
  badge?: (item: T) => ReactNode;
  /** Leading tile: what the item is (defaults by kind). */
  icon?: (item: T) => { icon: LucideIcon; tone?: Tone } | undefined;
  /** The one key number on the card: a price or a date. */
  metric?: (item: T) => ReactNode;
  getCity?: (item: T) => string | undefined;
  map?: boolean;
  emptyHint?: string;
  sort?: (a: T, b: T) => number;
  /**
   * A city's block in parts, each with its own heading (Hotels: one per stay when a city is slept in
   * twice, apart). Each item goes in the first part that `has` it, else the first part. Fewer than 2 parts: one block.
   * With a `start` date the blocks follow the route by date (Lisbon night 1, Porto, Lisbon night 2).
   */
  split?: (citySlug: string) => { key: string; part: string; start?: string; has: (item: T) => boolean }[] | undefined;
  /** Extra sections in the filter sheet (after City). */
  facets?: Facet<T>[];
  /** Above the list (list view only), e.g. Food's "Dishes to try" row. Gets the picked city and a way to open an item's sheet. */
  beforeList?: (ctx: { city: string | null; open: (id: string) => void }) => ReactNode;
}) {
  const { data, status, reload } = useContent();
  const ballots = useBallots();
  const people = usePeople();
  const byVotes = useVoteOrder();
  // Options planning help found that I have not seen yet (lib/explore-new.ts): marked "New" for this visit, and first among the options.
  const fresh = useExploreVisit((DISCOVER_ITEM_KINDS as readonly string[]).includes(kind) ? (kind as DiscoverItemKind) : null);
  // Options: the new ones first, then favourites, then the page's order. Chosen/booked: the page's order.
  const optionSort = useMemo(() => thenBy<T>(fresh.size ? (a, b) => Number(fresh.has(b.id)) - Number(fresh.has(a.id)) : undefined, thenBy<T>(byVotes, sort)), [fresh, byVotes, sort]);
  const cities = useCities();
  const location = useLocation();
  const { hash } = location;
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const view: View = map && params.get("view") === "map" ? "map" : "list";

  const [filterOpen, setFilterOpen] = useState(false);

  // --- filters: the facets (?kind=, ?tier=) narrow everything first, then the city, then the lane.
  // A facet value only counts when it is one of its options.
  const facetValues = facets.map((f) => {
    const v = params.get(f.param);
    return v && f.options.some((o) => o.id === v) ? v : null;
  });
  const facetKey = facetValues.join("|");
  /** Passes every active facet (but the one at `skip`). */
  const passes = (it: T, skip = -1) => facets.every((f, i) => i === skip || !facetValues[i] || f.match(it, facetValues[i]!));

  // "Open votes" (?vote=open): only options in a ballot that is still open (lib/ballots.ts). Family never see ballots.
  const openBallots = useMemo(() => (people.isFamily ? [] : ballots.filter((b) => b.kind === kind && b.open)), [people.isFamily, ballots, kind]);
  const closesById = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of openBallots) for (const o of b.options) m.set(o.item.id, b.closes);
    return m;
  }, [openBallots]);
  const voteOnly = params.get("vote") === "open" && closesById.size > 0;

  const live = useMemo(() => items.filter((i) => i.status !== "rejected"), [items]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: facets/passes are inline from the page; facetKey tracks the values
  const base = useMemo(() => live.filter((i) => passes(i) && (!voteOnly || closesById.has(i.id))), [live, facetKey, voteOnly, closesById]);
  const cf = useCityFilter(base, getCity);
  // getCity is an inline accessor from the page (new identity each render), so it is not a dependency of these memos
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const rejected = useMemo(
    () => (voteOnly ? [] : items.filter((i) => i.status === "rejected" && (!cf.city || citySlug(getCity(i)) === cf.city) && passes(i))),
    [items, cf.city, facetKey, voteOnly],
  );
  const visible = cf.items;

  // biome-ignore lint/correctness/useExhaustiveDependencies: inline getCity, as above
  const groups = useMemo(() => {
    const blocks = groupByCity(cf.items, cities, (x) => citySlug(getCity(x))).flatMap((g) => {
      const parts = split?.(g.slug);
      // Each item in the first part that has it, else the first part.
      const partOf = (it: T) => Math.max(0, parts?.findIndex((q) => q.has(it)) ?? 0);
      const parted =
        parts && parts.length > 1
          ? parts.map((p, i) => ({ ...g, id: i === 0 ? g.slug : `${g.slug}-${p.key}`, part: p.part as string | undefined, start: p.start, items: g.items.filter((it) => partOf(it) === i) }))
          : [{ ...g, id: g.slug, part: undefined as string | undefined, start: undefined as string | undefined, items: g.items }];
      return parted.map((b) => {
        const s = splitLanes(b.items);
        return { ...b, chosen: sort ? s.chosen.sort(sort) : s.chosen, options: optionSort ? s.options.sort(optionSort) : s.options };
      });
    });
    // A city in dated parts: put every block in date order (its part's start, else the city's arrival); stable otherwise.
    if (!blocks.some((b) => b.start)) return blocks;
    const at = (b: (typeof blocks)[number]) => b.start ?? cities.find((c) => c.slug === b.slug)?.arrive ?? "\uffff";
    return blocks.sort((a, b) => at(a).localeCompare(at(b)));
  }, [cf.items, cities, sort, optionSort, split]);
  // The progress strip is computed over every city, not just the filtered one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: inline getCity, as above
  const progress = useMemo(() => {
    return groupByCity(live, cities, (x) => citySlug(getCity(x))).map((g) => {
      const s = splitLanes(g.items);
      // A city in parts (stays) is chosen once every part has its chosen item.
      const parts = split?.(g.slug);
      const partOf = (it: T) => Math.max(0, parts?.findIndex((q) => q.has(it)) ?? 0);
      const chosen = parts && parts.length > 1 ? parts.every((_, i) => s.chosen.some((c) => partOf(c) === i)) : s.chosen.length > 0;
      return { slug: g.slug, name: g.city.en, chosen, options: s.options.length };
    });
  }, [live, cities, split]);

  // --- the open sheet: the item in the #hash
  const hashId = readHashId(hash);
  const openItem = hashId ? items.find((i) => i.id === hashId) : undefined;
  const lastOpen = useRef<T | undefined>(undefined);
  if (openItem) lastOpen.current = openItem;
  // Scroll target after a city/view switch (deep links, map pins); also opens a collapsed "Other options".
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [rejectedKey, setRejectedKey] = useState(0);
  // The city/view a sheet's item needs, if different from now.
  const listFor = (it: T, toList: boolean) => {
    const n = new URLSearchParams(location.search);
    // An old link's ?lane= (Chosen / Options tabs, before D.11) means nothing now.
    n.delete("lane");
    if (toList) n.delete("view");
    if (cf.city && citySlug(getCity(it)) !== cf.city) n.delete("city");
    if (voteOnly && !closesById.has(it.id)) n.delete("vote");
    // A facet that would hide it is cleared too.
    facets.forEach((f) => {
      const v = n.get(f.param);
      if (v && !f.match(it, v)) n.delete(f.param);
    });
    const search = n.toString();
    return { search: search ? `?${search}` : "", changed: search !== new URLSearchParams(location.search).toString() };
  };

  /** Change ?params in place, keeping the #hash (setSearchParams would drop it). */
  const update = (mut: (n: URLSearchParams) => void, hashTo = hash) => {
    const n = new URLSearchParams(location.search);
    mut(n);
    const search = n.toString();
    navigate({ search: search ? `?${search}` : "", hash: hashTo }, { replace: true, preventScrollReset: true, state: location.state });
  };
  const setView = (v: View) => update((n) => (v === "map" ? n.set("view", "map") : n.delete("view")));
  const setParam = (param: string, v: string | null) => update((n) => (v ? n.set(param, v) : n.delete(param)));
  const clearFilters = () =>
    update((n) => {
      n.delete("city");
      n.delete("vote");
      facets.forEach((f) => n.delete(f.param));
    });

  /** Open item `id`'s sheet: push #id (Back closes it), switching city/view so its card is in the list behind. */
  const openSheet = (id: string, toList = false) => {
    const it = items.find((i) => i.id === id);
    if (!it) return;
    const { search, changed } = listFor(it, toList);
    if (laneOf(it.status) === "rejected") setRejectedKey((k) => k + 1);
    setSelected(id);
    // Also when its card is hidden behind a closed "Other options" (from the map, the dishes sheet).
    if (changed || toList || !document.getElementById(id)) setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));
    navigate({ search, hash: id }, { preventScrollReset: true, state: { sheet: true } });
  };
  const closeSheet = () => {
    // Opened here: go back (the entry we pushed). Arrived by a deep link: drop the hash in place.
    if ((location.state as { sheet?: boolean } | null)?.sheet) navigate(-1);
    else navigate({ search: location.search, hash: "" }, { replace: true, preventScrollReset: true });
  };
  const stepTo = (id: string) => {
    navigate({ search: location.search, hash: id }, { replace: true, preventScrollReset: true, state: location.state });
    setSelected(id);
    // Keep the card in view behind the sheet (the laptop panel leaves the list visible).
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() }));
  };

  // A deep link (or Back/Forward) to #id: make its card visible in the list. Opening from a card needs nothing.
  const arrived = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the #hash (and the first load of content), not every items change
  useEffect(() => {
    if (!openItem) {
      arrived.current = "";
      return;
    }
    if (arrived.current === hash) return;
    arrived.current = hash;
    if ((location.state as { sheet?: boolean } | null)?.sheet) return;
    const { search, changed } = listFor(openItem, false);
    if (laneOf(openItem.status) === "rejected") setRejectedKey((k) => k + 1);
    setSelected(openItem.id);
    if (changed) navigate({ search, hash }, { replace: true, preventScrollReset: true, state: location.state });
    setFocus((f) => ({ id: openItem.id, n: (f?.n ?? 0) + 1 }));
  }, [hash, !!data]);

  useEffect(() => {
    if (!focus) return;
    // After the city/view switch (or the opened "Other options") has rendered the card.
    const timer = setTimeout(() => document.getElementById(focus.id)?.scrollIntoView({ block: "start", behavior: scrollBehavior() }), 60);
    return () => clearTimeout(timer);
  }, [focus]);

  const pins = useMemo<MapPin[]>(
    () =>
      view !== "map"
        ? []
        : visible
            .filter((i) => i.lat != null && i.lng != null)
            .map((i) => ({
              id: i.id,
              lat: i.lat!,
              lng: i.lng!,
              label: i.name_en,
              labelLocal: i.name_local,
              kind,
              icon: KIND_ICON[kind],
              showLabel: true,
              muted: laneOf(i.status) === "options",
            })),
    [view, visible, kind],
  );

  if (!data && status === "error") return <LoadError onRetry={reload} />;
  if (!data) return <SkeletonList rows={6} />;

  const label = KIND_META[kind].label;
  const w = t.explore.collection;
  if (!items.length) return <EmptyState title={w.emptyTitle(label)} body={emptyHint ?? w.emptyBody} />;

  /** The props a card and its sheet share. */
  const viewProps = (item: T, showCity: boolean) => {
    const tile = icon?.(item);
    return {
      item,
      kind,
      icon: tile?.icon,
      tone: tile?.tone,
      subtitle: subtitle?.(item),
      when: when?.(item),
      metric: metric?.(item),
      showCity,
    };
  };
  // Ballots (lib/ballots.ts): a short list for one decision. Only their options ask for reactions, on the card itself.
  const ballotId = params.get("ballot");
  const ballotView = ballotId ? ballots.find((b) => b.id === ballotId && b.kind === kind) : undefined;
  const ballotItems = ballotView ? ballotView.options.map((o) => items.find((i) => i.id === o.item.id)).filter((i): i is T => !!i) : [];
  if (optionSort) ballotItems.sort(optionSort);
  const card = (item: T, showCity: boolean) => (
    <ItemCard
      key={item.id}
      {...viewProps(item, showCity)}
      // One badge on the face: "New" comes before the page's own. The mark says when it was on screen: that, not opening the list, is seeing the option.
      badge={fresh.has(item.id) ? <NewMark onSeen={() => markExploreSeen([item.id])} /> : badge?.(item)}
      selected={openItem?.id === item.id}
      onOpen={() => openSheet(item.id)}
    />
  );

  // ‹ › in the sheet follow the list's order: city by city, the chosen then the other options; or the rejected list.
  const order: T[] = !openItem
    ? []
    : ballotView && ballotItems.some((i) => i.id === openItem.id)
      ? ballotItems
      : openItem.status === "rejected"
        ? rejected
        : groups.flatMap((g) => [...g.chosen, ...g.options]);
  const at = openItem ? order.findIndex((i) => i.id === openItem.id) : -1;
  // After closing, keep rendering the last item (open=false) so the sheet can slide out instead of vanishing.
  const sheetItem = openItem ?? lastOpen.current;
  const sheet = sheetItem && (
    <ItemSheet
      {...viewProps(sheetItem, !cf.city)}
      open={!!openItem}
      onClose={closeSheet}
      facts={facts?.(sheetItem)}
      actions={actions?.(sheetItem)}
      href={href?.(sheetItem)}
      onLocate={
        openItem && map && openItem.lat != null
          ? () => {
              setSelected(openItem.id);
              update((n) => n.set("view", "map"), "");
            }
          : undefined
      }
      nav={
        at >= 0
          ? {
              index: at,
              total: order.length,
              onPrev: at > 0 ? () => stepTo(order[at - 1].id) : undefined,
              onNext: at < order.length - 1 ? () => stepTo(order[at + 1].id) : undefined,
            }
          : undefined
      }
    >
      {body?.(sheetItem)}
    </ItemSheet>
  );

  // --- the filter sheet and the chips under the bar
  const cityNames = new Map(cities.map((c) => [citySlug(c.slug), c.name_en]));
  // Per city, its progress: "✓" once something is chosen there, else "10 to decide".
  const cityOptions = progress.map((c) => ({
    id: c.slug,
    label: c.name,
    hint: c.chosen ? <Check size={14} aria-label={w.chosenMark} className="text-positive" /> : c.options > 0 ? w.toVote(c.options) : undefined,
  }));
  const facetSections: FilterSection[] = facets
    .map((f, fi) => {
      // Counts for this facet: within the city, ignoring its own value.
      const pool = live.filter((i) => passes(i, fi) && (!cf.city || citySlug(getCity(i)) === cf.city));
      const anywhere = live.filter((i) => passes(i, fi));
      return {
        id: f.param,
        label: f.label,
        value: facetValues[fi],
        onChange: (v: string | null) => setParam(f.param, v),
        options: f.options
          .filter((o) => o.id === facetValues[fi] || anywhere.some((i) => f.match(i, o.id)))
          .map((o) => ({ ...o, hint: pool.filter((i) => f.match(i, o.id)).length })),
      };
    })
    .filter((s) => s.options.length > 1 || s.value);
  // Open votes: the options still waiting for reactions (count within the city).
  const voteCount = cf.items.filter((i) => closesById.has(i.id)).length;
  const nextClose = [...closesById.values()].sort()[0];
  const voteSection: FilterSection[] =
    closesById.size > 0 || voteOnly
      ? [
          {
            id: "vote",
            label: nextClose ? `${w.voting} · ${w.nextCloses(fmtDate(nextClose))}` : w.voting,
            value: voteOnly ? "open" : null,
            onChange: (v: string | null) => update((n) => (v ? n.set("vote", v) : n.delete("vote"))),
            options: [{ id: "open", label: w.openVotes, hint: voteCount }],
          },
        ]
      : [];
  const sections: FilterSection[] = [
    ...(cityOptions.length > 1 || cf.city
      ? [{ id: "city", label: w.city, allLabel: w.allCities, value: cf.city, onChange: (v: string | null) => setParam("city", v), options: cityOptions }]
      : []),
    ...facetSections,
    ...voteSection,
  ];
  const chips = [
    ...(cf.city ? [{ key: "city", label: cityNames.get(cf.city) ?? cf.city, onRemove: () => setParam("city", null) }] : []),
    ...(voteOnly ? [{ key: "vote", label: w.openVotes, onRemove: () => setParam("vote", null) }] : []),
    ...facets.flatMap((f, fi) => {
      const v = facetValues[fi];
      const o = v ? f.options.find((x) => x.id === v) : undefined;
      return o ? [{ key: f.param, label: o.label, onRemove: () => setParam(f.param, null) }] : [];
    }),
  ];
  const chosenCities = progress.filter((c) => c.chosen).length;

  if (ballotView && view === "list")
    return (
      <div>
        <BallotHeader ballot={ballotView} onShowAll={() => setParam("ballot", null)} />
        <CardGrid single className="mt-3" gap="gap-3">
          {ballotItems.map((i) => card(i, !ballotView.city))}
        </CardGrid>
        {sheet}
      </div>
    );

  return (
    <div>
      <div className={STICKY}>
        {/* On the narrowest phones the buttons drop below the progress line rather than clip it. */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="max-w-full min-w-0 grow">
            <p className="flex h-10 items-center gap-1.5 px-1 text-sm text-ink-2">
              <Check size={16} className="shrink-0 text-positive" aria-hidden />
              <span className="truncate">
                <span className="font-semibold text-ink tabular-nums">{w.citiesChosenCount(chosenCities, progress.length)}</span> {w.citiesChosen}
              </span>
            </p>
          </div>
          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            {sections.length > 0 && <FilterButton count={chips.length} onClick={() => setFilterOpen(true)} />}
            {map && <MapButton on={view === "map"} onChange={(on) => setView(on ? "map" : "list")} />}
          </div>
        </div>
        <ActiveFilters chips={chips} onClear={clearFilters} />
      </div>
      <p role="status" className="sr-only">
        {t.explore.shown(visible.length)}
      </p>
      <FilterSheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        sections={sections}
        onClear={clearFilters}
        active={chips.length}
        shown={visible.length}
      />
      {view === "list" && beforeList?.({ city: cf.city || null, open: (id) => openSheet(id) })}

      {view === "map" ? (
        pins.length > 0 ? (
          <TripMap
            pins={pins}
            selectedId={selected}
            onSelect={setSelected}
            onDetails={(pin) => openSheet(pin.id, true)}
            gestures="full"
            className="mt-3 h-[65dvh] min-h-60 lg:h-[70dvh]"
            ariaLabel={w.mapOf(label)}
          />
        ) : (
          <EmptyState className="mt-4" compact title={w.nothingToMap} body={w.noLocations} />
        )
      ) : visible.length === 0 ? (
        <EmptyState
          className="mt-4"
          compact
          title={w.nothingHere}
          body={chips.length ? w.nothingMatches : w.allRejected}
        />
      ) : (
        <div className="mt-2 space-y-5 sm:mt-4 sm:space-y-8">
          {groups.map((g) => (
            <CityGroup key={g.id} slug={g.id} name={g.city.en || w.otherCity} part={g.part} chosen={g.chosen} options={g.options} focusId={focus?.id} render={(i) => card(i, false)} />
          ))}
        </div>
      )}

      {view === "list" && rejected.length > 0 && (
        <Disclosure key={rejectedKey} defaultOpen={rejectedKey > 0} title={w.showRejected} count={rejected.length} className="mt-6">
          <CardGrid single gap="gap-3">{rejected.map((i) => card(i, !cf.city))}</CardGrid>
        </Disclosure>
      )}

      {sheet}
    </div>
  );
}

/** One city's block: the chosen item first; the rest behind "Other options" once something is chosen. */
function CityGroup<T extends CardItem>({
  slug,
  name,
  part,
  chosen,
  options,
  focusId,
  render,
}: {
  slug: string;
  name: string;
  /** One of the city's stays: "night 2 · Fri 12 Feb" after its name. */
  part?: string;
  chosen: T[];
  options: T[];
  focusId?: string;
  render: (item: T) => ReactNode;
}) {
  // Its chosen items are right under the heading, each with its own state: the heading does not say it again.
  const clear = useSwitch("clear-pages");
  const focusInOptions = !!focusId && options.some((o) => o.id === focusId);
  return (
    <section id={`city-${slug}`} aria-label={part ? `${name} · ${part}` : name}>
      <h2 className="mb-1.5 flex flex-wrap items-baseline gap-x-2 font-display text-lead leading-6 font-medium text-ink sm:mb-2 sm:text-xl">
        {name}
        {part && <span className="font-sans text-sm font-medium text-ink-2">· {part}</span>}
        {chosen.length > 0 && clear ? null : chosen.length > 0 ? (
          // The shared status part (roadmap D.8, W-F17): Chosen, or Booked once every chosen item is.
          <ItemState state={chosen.every((c) => isBooked(c.status)) ? "booked" : "chosen"} className="font-sans" />
        ) : (
          options.length > 0 && <span className="font-sans text-sm font-normal text-ink-3">{t.explore.collection.toVoteOn(options.length)}</span>
        )}
      </h2>
      {/* One column on every page and at every width (W-F18): the cards are a list to read down, not a grid. */}
      {chosen.length > 0 && <CardGrid single gap="gap-3">{chosen.map(render)}</CardGrid>}
      {options.length > 0 &&
        (chosen.length > 0 ? (
          <Disclosure key={focusInOptions ? `f-${focusId}` : "d"} defaultOpen={focusInOptions} title={t.explore.collection.otherOptions} count={options.length} className="mt-1">
            <CardGrid single gap="gap-3">{options.map(render)}</CardGrid>
          </Disclosure>
        ) : (
          <CardGrid single gap="gap-3">{options.map(render)}</CardGrid>
        ))}
    </section>
  );
}
