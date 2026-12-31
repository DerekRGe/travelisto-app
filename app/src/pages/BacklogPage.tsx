import { useSwitch } from "@/lib/switches";
import { questionAudience } from "@/shared/idea-questions";
import { m } from "motion/react";
import { useReducedMotion } from "@/lib/reduce-motion";
import { Loader2, Search, X, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { EmptyState } from "@/components/EmptyState";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { LoadError } from "@/components/LoadError";
import { SkeletonList } from "@/components/Skeleton";
import { StatusTabs, type TabDef } from "@/components/StatusTabs";
import { ActiveFilters, FilterButton, FilterSheet, type FilterSection } from "@/components/explore/FilterSheet";
import { BacklogComposer } from "@/components/collab/BacklogComposer";
import { BacklogRow, QuestionRow } from "@/components/collab/BacklogRow";
import { BacklogSheet } from "@/components/collab/BacklogSheet";
import { typeMeta } from "@/components/collab/meta";
import { OutcomeLine } from "@/components/collab/YourIdeas";
import { Chip } from "@/components/ui/Chip";
import { locale, t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { BACKLOG_TYPES, type BacklogItem, type BacklogStatus, type BacklogType } from "@/shared/api";
import { cityName, useCities, usePlanLinks } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { hashId as readHashId } from "@/shared/safe-decode";

type Lane = "open" | "voting" | "done";
const LANE_IDS: readonly Lane[] = ["open", "voting", "done"];
const lanes = (): TabDef<Lane>[] => LANE_IDS.map((id) => ({ id, label: t.collab.backlogPage.lanes[id] }));
const laneOf = (s: BacklogStatus): Lane => (s === "in-changeset" ? "voting" : s === "accepted" || s === "done" || s === "declined" ? "done" : "open");
const isLane = (s: string | null): s is Lane => !!s && (LANE_IDS as readonly string[]).includes(s);
/** Rows rendered before "Show more". */
const PAGE = 40;

const STICKY =
  "sticky top-[calc(var(--header-row,3.5rem)+env(safe-area-inset-top)+var(--dev-bar-h,0px))] z-20 -mx-4 bg-paper/90 px-4 py-2 backdrop-blur-md sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:bg-transparent lg:px-0 lg:backdrop-blur-none";

/** One line on how ideas reach the plan, once the automation is on. */
function TriageNote() {
  const triage = usePeople().state?.triage;
  if (!triage?.enabled) return null;
  return (
    <p className="mt-3 flex items-start gap-2 text-sm text-ink-3">
      {triage.running ? (
        <Loader2 size={16} className="mt-0.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
      ) : (
        <Zap size={16} className="mt-0.5 shrink-0" aria-hidden />
      )}
      <span>
        {triage.running ? t.collab.backlogPage.triageRunning : t.collab.backlogPage.triageAuto}
        {t.collab.backlogPage.bigWait}
      </span>
    </p>
  );
}

/** "This week", then one heading per month ("September 2026"), newest first. */
function groupByWhen(items: BacklogItem[]): { key: string; label: string; items: BacklogItem[] }[] {
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString();
  const month = new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" });
  const groups: { key: string; label: string; items: BacklogItem[] }[] = [];
  for (const b of items) {
    const key = b.created_at >= weekAgo ? "week" : b.created_at.slice(0, 7);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      const label = key === "week" ? t.collab.backlogPage.thisWeek : month.format(new Date(`${key}-15T12:00:00Z`));
      g = { key, label, items: [] };
      groups.push(g);
    }
    g.items.push(b);
  }
  return groups;
}

/**
 * Ideas: the composer, then any questions for the group (pinned, whatever the filters), then one
 * stage at a time as a compact list grouped by week and month. Search covers the title, text,
 * notes, link, city, type and who added it; Filter picks a type and a person. Tapping a row opens
 * its sheet (BacklogSheet), which holds everything else.
 *
 * URL state: ?stage=voting&type=restaurant&by=Blair, and the open idea in the #hash (opening pushes,
 * so Back closes the sheet; stepping replaces). Links like /backlog#bl-xxxx from Home or a
 * proposal switch to the right stage, drop filters that hide it, and open the sheet.
 */
/** A list this short is read, not searched. */
const SEARCH_FROM = 8;

export default function BacklogPage() {
  const clear = useSwitch("clear-pages");
  const people = usePeople();
  const cities = useCities();
  const planLinks = usePlanLinks();
  const reduce = useReducedMotion();
  const tx = t.collab.backlogPage;
  const all = people.state?.backlog ?? [];
  const location = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const stage = params.get("stage");
  const lane: Lane = isLane(stage) ? stage : "open";
  const type = params.get("type") as BacklogType | null;
  const by = params.get("by");
  // "Yours" is the first view: my own ideas and where each ended up. ?show=all shows everyone's.
  const mineOnly = params.get("show") !== "all" && !!people.me;
  const [query, setQuery] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  /** Change ?params in place, keeping the #hash. */
  const setParams = (changes: Record<string, string | null>) => {
    const n = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || (key === "stage" && value === "open")) n.delete(key);
      else n.set(key, value);
    }
    if (n.toString() === location.search.replace(/^\?/, "")) return;
    const search = n.toString();
    navigate({ search: search ? `?${search}` : "", hash: location.hash }, { replace: true, preventScrollReset: true, state: location.state });
  };
  const clearFilters = () => {
    setParams({ type: null, by: null });
    setQuery("");
  };

  // --- the list: questions pinned on top, then the stage, filtered and searched
  const questions = useMemo(() => all.filter((b) => b.status === "question").sort((a, b) => b.created_at.localeCompare(a.created_at)), [all]);
  const needle = query.trim().toLocaleLowerCase();
  // Searched (not questions), before the Type and Added-by filters: the filter sheet counts from this.
  const searched = useMemo(
    () =>
      all.filter((b) => {
        if (b.status === "question") return false;
        if (!needle) return true;
        const city = b.city ? cityName(cities, b.city).en : "";
        return [b.title, b.body, b.resolution_note, b.url, city, b.created_by, typeMeta(b.type).label].some((s) => s?.toLocaleLowerCase().includes(needle));
      }),
    [all, needle, cities],
  );
  const isMe = people.isMe;
  const filtered = useMemo(
    () => searched.filter((b) => (!type || b.type === type) && (!by || b.created_by === by) && (!mineOnly || isMe(b.created_by_id, b.created_by))),
    [searched, type, by, mineOnly, isMe],
  );
  const counts = useMemo(() => {
    const c: Record<Lane, number> = { open: 0, voting: 0, done: 0 };
    for (const b of filtered) c[laneOf(b.status)]++;
    return c;
  }, [filtered]);
  const shown = useMemo(() => filtered.filter((b) => laneOf(b.status) === lane).sort((a, b) => b.created_at.localeCompare(a.created_at)), [filtered, lane]);
  const groups = useMemo(() => groupByWhen(shown.slice(0, limit)), [shown, limit]);

  // A new stage, filter or search starts at the first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on these inputs only
  useEffect(() => setLimit(PAGE), [lane, type, by, needle]);

  // --- the open sheet: the idea in the #hash
  const hashId = readHashId(location.hash);
  const openItem = hashId ? all.find((b) => b.id === hashId) : undefined;
  const lastOpen = useRef<BacklogItem | undefined>(undefined);
  if (openItem) lastOpen.current = openItem;
  const openSheet = (id: string) => navigate({ search: location.search, hash: id }, { preventScrollReset: true, state: { sheet: true } });
  const stepTo = (id: string) => navigate({ search: location.search, hash: id }, { replace: true, preventScrollReset: true, state: location.state });
  const closeSheet = () => {
    // Opened here: go back (the entry we pushed). Arrived by a deep link: drop the hash in place.
    if ((location.state as { sheet?: boolean } | null)?.sheet) navigate(-1);
    else navigate({ search: location.search, hash: "" }, { replace: true, preventScrollReset: true });
  };

  // A deep link to an idea this view hides: switch to its stage and drop the filters that hide it,
  // then scroll its row into view behind the sheet.
  const arrived = useRef("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the #hash (and the first load), not every refresh
  useEffect(() => {
    if (!openItem || arrived.current === openItem.id) return;
    arrived.current = openItem.id;
    if (openItem.status !== "question" && !shown.some((b) => b.id === openItem.id)) {
      setParams({
        stage: laneOf(openItem.status),
        ...(type && openItem.type !== type ? { type: null } : {}),
        ...(by && openItem.created_by !== by ? { by: null } : {}),
        ...(mineOnly && !people.isMe(openItem.created_by_id, openItem.created_by) ? { show: "all" } : {}),
      });
      if (needle) setQuery("");
    }
    // Rows past "Show more" aren't rendered: open the list far enough to reach it.
    const at = all
      .filter((b) => b.status !== "question" && laneOf(b.status) === laneOf(openItem.status))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .findIndex((b) => b.id === openItem.id);
    if (at >= PAGE) setLimit(at + PAGE);
    const timer = setTimeout(() => document.getElementById(openItem.id)?.scrollIntoView({ block: "center" }), 80);
    return () => clearTimeout(timer);
  }, [openItem?.id]);

  // ‹ › in the sheet follow the list it was opened from: the questions, or this stage.
  const order = openItem?.status === "question" ? questions : shown;
  const at = openItem ? order.findIndex((b) => b.id === openItem.id) : -1;
  const sheetItem = openItem ?? lastOpen.current;

  // --- filters: Type and Added by, with how many each leaves in this stage
  const travelers = [...new Set([...(people.me?.travelers ?? []), ...all.map((b) => b.created_by)])];
  const inLane = searched.filter((b) => laneOf(b.status) === lane);
  const who = (name: string) => (name === people.me?.name ? tx.you(name) : name);
  const sections: FilterSection[] = [
    {
      id: "type",
      label: tx.type,
      allLabel: tx.allTypes,
      value: type,
      onChange: (v) => setParams({ type: v }),
      options: BACKLOG_TYPES.filter((ty) => ty === type || all.some((b) => b.type === ty)).map((ty) => {
        const tm = typeMeta(ty);
        return { id: ty, label: tm.label, icon: <tm.icon size={14} aria-hidden />, hint: inLane.filter((b) => b.type === ty && (!by || b.created_by === by)).length };
      }),
    },
    {
      id: "by",
      label: tx.addedBy,
      allLabel: tx.everyone,
      value: by,
      onChange: (v) => setParams({ by: v, show: v ? "all" : null }),
      options: travelers.map((name) => ({ id: name, label: who(name), hint: inLane.filter((b) => b.created_by === name && (!type || b.type === type)).length })),
    },
  ];
  const active = (type ? 1 : 0) + (by ? 1 : 0);
  const chips = [
    ...(type ? [{ key: "type", label: typeMeta(type).label, onRemove: () => setParams({ type: null }) }] : []),
    ...(by ? [{ key: "by", label: who(by), onRemove: () => setParams({ by: null }) }] : []),
  ];

  const noState = !people.state;
  const loading = noState && people.connection === "loading";
  const failed = noState && (people.connection === "offline" || people.connection === "signed-out");
  const narrowed = active > 0 || !!needle;
  // Nobody has dropped an idea: the filters, the stages and the search have nothing to work on, so they wait (W-F13).
  const bare = !noState && all.length === 0;
  // What others have in this stage, for a person whose own list is empty.
  const othersHere = mineOnly ? searched.filter((b) => laneOf(b.status) === lane && !isMe(b.created_by_id, b.created_by)).length : 0;

  return (
    <FeatureScaffold group="backlog" about={tx.lede}>
      <BacklogComposer onAdded={() => setParams({ stage: null })} />
      <TriageNote />

      {questions.length > 0 && (
        <section aria-labelledby="bl-questions" className="mt-8">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 id="bl-questions" className="font-display text-lg font-medium text-ink">
              {tx.questionsTitle} <span className="text-ink-3 tabular-nums">{questions.length}</span>
            </h2>
            {questions.some((q) => questionAudience(q) === "group") && <span className="hidden text-xs text-ink-3 sm:inline">{tx.anyoneCanAnswer}</span>}
          </div>
          <ul className="card divide-y divide-line overflow-hidden border-accent/30">
            {questions.map((q) => (
              <li key={q.id}>
                <QuestionRow item={q} onOpen={() => openSheet(q.id)} selected={openItem?.id === q.id} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {!bare && (
      <div className={`${STICKY} mt-6`}>
        {people.me && (
          <div role="group" aria-label={t.capture.yours.chipsLabel} className="mb-2 flex gap-2">
            <Chip pressed={mineOnly} onClick={() => setParams({ show: null })}>
              {t.capture.yours.chip}
            </Chip>
            <Chip pressed={!mineOnly} onClick={() => setParams({ show: "all" })}>
              {t.capture.yours.everyone}
            </Chip>
          </div>
        )}
        <StatusTabs tabs={lanes()} value={lane} onChange={(l) => setParams({ stage: l })} counts={counts} hideEmpty={false} label={tx.stage} fill />
        {(!clear || all.length > SEARCH_FROM || narrowed) && <div className="mt-2 flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
            <label className="sr-only" htmlFor="backlog-search">
              {tx.search}
            </label>
            <input
              id="backlog-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tx.search}
              enterKeyHint="search"
              className="field pr-11 pl-9 [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={tx.clearSearch}
                title={tx.clearSearch}
                {...iconOnly("clear")}
                className="absolute top-1/2 right-0.5 grid size-10 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:text-ink"
              >
                <X size={16} aria-hidden />
              </button>
            )}
          </div>
          <FilterButton count={active} onClick={() => setFilterOpen(true)} />
        </div>}
        <ActiveFilters chips={chips} onClear={clearFilters} />
      </div>
      )}

      <div className="mt-3">
        {loading ? (
          <SkeletonList rows={6} rowClassName="h-16" />
        ) : failed ? (
          <LoadError onRetry={people.refresh} message={tx.loadError} />
        ) : bare ? (
          <RoleEmptyState compact words={t.empty.ideas} />
        ) : shown.length === 0 && mineOnly && !narrowed && othersHere > 0 ? (
          <EmptyState
            compact
            title={t.empty.ideasYoursEmpty.title}
            body={t.empty.ideasYoursEmpty.body(othersHere)}
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setParams({ show: "all" })}>
                {t.empty.ideasYoursEmpty.step}
              </button>
            }
          />
        ) : shown.length === 0 ? (
          <EmptyState
            compact
            title={narrowed ? tx.noMatch : tx.nothingHere}
            body={narrowed ? tx.noMatchBody : tx.empty[lane]}
            action={
              narrowed && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>
                  {tx.clearFilters}
                </button>
              )
            }
          />
        ) : (
          <div className="space-y-5">
            {groups.map((g) => (
              <section key={g.key} aria-label={g.label}>
                <h3 className="subhead mb-2">{g.label}</h3>
                <ul className="card divide-y divide-line overflow-hidden">
                  {g.items.map((b) => (
                    <m.li
                      key={b.id}
                      initial={b.id.startsWith("tmp-") ? (reduce ? { opacity: 0 } : { opacity: 0, y: -6 }) : false}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                    >
                      <BacklogRow item={b} onOpen={() => openSheet(b.id)} selected={openItem?.id === b.id} linked={planLinks.get(b.id)?.length ?? 0} />
                      {mineOnly && <OutcomeLine item={b} className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-3.5 pb-2.5 pl-15 text-meta text-ink-3" />}
                    </m.li>
                  ))}
                </ul>
              </section>
            ))}
            {shown.length > limit && (
              <button type="button" className="btn btn-secondary w-full" onClick={() => setLimit((n) => n + PAGE)}>
                {tx.showMore(Math.min(PAGE, shown.length - limit))}
              </button>
            )}
          </div>
        )}
      </div>

      <FilterSheet open={filterOpen} onClose={() => setFilterOpen(false)} sections={sections} onClear={clearFilters} active={active} shown={shown.length} />
      {sheetItem && (
        <BacklogSheet
          item={sheetItem}
          open={!!openItem}
          onClose={closeSheet}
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
        />
      )}
    </FeatureScaffold>
  );
}
