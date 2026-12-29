import clsx from "clsx";
import { CalendarDays, CornerDownLeft, FileText, MapPin, Search } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { canOpen, SEARCH_NAV_ITEMS } from "@/app/nav";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { norm, score } from "@/lib/search-score";
import { cityName, KIND_META, routeCities, useCities, useItemIndex } from "@/lib/items";
import { isImeComposing } from "@/lib/keys";
import { useRoleLinks } from "@/lib/links";
import { useNavMode } from "@/lib/nav-phase";
import { useNavViewer } from "@/lib/nav-viewer";
import type { PhaseMode } from "@/lib/phase";
import { useToday, useTripDays } from "@/lib/trip";
import { FullScreenDialog } from "@/components/ui/FullScreenDialog";
import { track } from "@/lib/track";
import { lang, t } from "@/i18n";
import { documentFileLangs, documentPath, documentTitle, useDocuments } from "@/lib/documents";
import { tripSettings } from "@/shared/trip-settings";

/** Open the palette from anywhere (e.g. a search button). ⌘K / Ctrl+K / "/" also open it. */
export const openSearch = () => window.dispatchEvent(new Event(`${tripSettings().storagePrefix}:search`));

interface Result {
  key: string;
  type: "section" | "page" | "item" | "day" | "city" | "document";
  /** The title's language when it is not the reader's (a document titled only in the other language). */
  titleLang?: string;
  /** Heading shown above the first result of a group (empty-query suggestions) */
  group?: string;
  title: string;
  zh?: string;
  sub?: string;
  href: string;
  color?: string;
  score: number;
}

/**
 * Empty-query shortcuts to the pages that matter in each phase (lib/phase.ts), shown after the next day.
 * Planning has none (the sidebar and tabs have the nav). Like every result that is a page, a shortcut is offered only to
 * someone who can open it (app/nav.ts `canOpen`): a follower gets no travelers' page, a traveler no owner's.
 */
const SHORTCUTS: Record<PhaseMode, string[]> = {
  planning: [],
  "final-week": ["/prepare", "/bookings"],
  trip: ["/spend", "/bookings", "/map"],
  after: ["/spend", "/journal", "/keepsake", "/itinerary"],
};

/**
 * ⌘K palette: searches sections, page titles + summaries, every item
 * (name_en / name_local / city) and days, then navigates. With an empty query it
 * suggests, by the trip's phase: the next (or current) trip day (not after the trip), a few pages, and the route's cities. Deliberately no
 * open/close animation: it's a keyboard tool used many times a day.
 * Mounted once in the shell.
 */
export function SearchPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const navigate = useNavigate();
  const { data } = useContent();
  const index = useItemIndex();
  const cities = useCities();
  const days = useTripDays();
  const today = useToday();
  const mode = useNavMode();

  useEffect(() => {
    if (open) track("search.open");
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Modifier only: a bare "/" would fire from speech input and can't be turned off (WCAG 2.1.4).
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(`${tripSettings().storagePrefix}:search`, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(`${tripSettings().storagePrefix}:search`, onOpen);
    };
  }, []);

  const viewer = useNavViewer();
  const links = useRoleLinks();
  // Travelers' documents (lib/documents.ts: a follower's stays empty and is never asked for).
  const { documents } = useDocuments();
  const results = useMemo<Result[]>(() => {
    const terms = norm(q).trim().split(/\s+/).filter(Boolean);
    const out: Result[] = [];
    if (!terms.length) {
      // Empty query: the next day on the plan (not after the trip), the phase's shortcuts, then the route's cities. Not the whole nav (the sidebar and tabs have it).
      // (Family can only open days that are in their plan.)
      const openable = days.filter((d) => links.day(d.date));
      const next = mode === "after" ? undefined : (openable.find((d) => d.date >= today) ?? openable.at(-1));
      if (next) {
        const c = cityName(cities, next.city);
        const label = next.date === today ? t.shell.search.today : t.shell.search.nextUp;
        out.push({ key: `day:${next.date}`, type: "day", group: label, title: next.title ?? (c.en || t.shell.search.day), sub: [next.n > 0 ? t.common.dates.dayN(next.n) : "", fmtDay(next.date)].filter(Boolean).join(" · "), href: links.day(next.date)!, score: 0 });
      }
      for (const to of SHORTCUTS[mode]) {
        const n = SEARCH_NAV_ITEMS.find((i) => i.to === to);
        if (n && canOpen(n, viewer, mode)) out.push({ key: `nav:${to}`, type: "section", group: t.shell.search.goTo, title: n.label, sub: n.blurb, href: to, score: 0 });
      }
      routeCities(cities)
        .slice(0, 6)
        .forEach((c) => {
          const href = links.city(c.slug);
          if (href) out.push({ key: `city:${c.slug}`, type: "city", group: t.shell.nav.destinations.label, title: c.name_en, href, color: KIND_META.destination.pin, score: 0 });
        });
      return out;
    }
    for (const n of SEARCH_NAV_ITEMS) {
      // The one eligibility rule: never a page that would then refuse this person. A follower still finds a hotel or a
      // city by name below, through the links their role has (lib/links.ts).
      if (!canOpen(n, viewer, mode)) continue;
      const s = score(terms, n.label, `${n.zh} ${n.blurb}`);
      if (s) out.push({ key: `nav:${n.to}`, type: "section", title: n.label, sub: n.blurb, href: n.to, score: s + 15 });
    }
    for (const p of data?.pages ?? []) {
      const s = score(terms, p.title, `${p.summary ?? ""} ${p.group} ${p.path}`);
      if (s) out.push({ key: `page:${p.slug}`, type: "page", title: p.title, sub: p.summary, href: `/${p.slug}`, score: s + 5 });
    }
    for (const it of index.values()) {
      const c = cityName(cities, it.city);
      const s = score(terms, it.name_en, `${it.name_local ?? ""} ${c.en} ${c.zh ?? ""} ${KIND_META[it.kind].label} ${it.id}`);
      const href = links.item(it.id);
      if (s && href)
        out.push({
          key: `item:${it.id}`,
          type: "item",
          title: it.name_en,
          zh: it.name_local,
          sub: [KIND_META[it.kind].label, c.en].filter(Boolean).join(" · "),
          href,
          color: KIND_META[it.kind].pin,
          score: s + (it.status === "rejected" ? -10 : 0),
        });
    }
    // A trip document by its title in any of its languages, shown in the reader's (roadmap F.7). The list is a traveler's only.
    for (const doc of documents ?? []) {
      const shown = documentTitle(doc, lang());
      const s = score(terms, shown.title, doc.languages.map((l) => l.title).join(" "));
      // "Document · Only in Spanish" when its file is not in the reader's language, so a match on the other title is not a surprise (F.8).
      const files = documentFileLangs(doc);
      const only = files.length === 1 && files[0] !== lang() ? t.documents.row.onlyIn(t.documents.lang[files[0]]) : "";
      if (s) out.push({ key: `doc:${doc.id}`, type: "document", title: shown.title, titleLang: shown.inReaderLang ? undefined : shown.lang, sub: [t.shell.search.kind.document, only].filter(Boolean).join(" · "), href: documentPath(doc.id), score: s + 10 });
    }
    for (const d of days) {
      const c = cityName(cities, d.city);
      const s = score(terms, d.title ?? fmtDay(d.date), `${d.date} ${fmtDay(d.date)} day ${d.n} ${t.common.dates.dayN(d.n)} ${c.en} ${c.zh ?? ""}`);
      const href = links.day(d.date);
      if (s && href) out.push({ key: `day:${d.date}`, type: "day", title: d.title ?? `${c.en || t.shell.search.day}`, sub: `${t.common.dates.dayN(d.n)} · ${fmtDay(d.date)}`, href, score: s });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 40);
  }, [q, data, index, cities, days, today, viewer, links, mode, documents]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional: reset the highlighted row whenever the query changes
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (r: Result | undefined) => {
    if (!r) return;
    setOpen(false);
    navigate(r.href);
  };
  const activeId = results[active] ? `search-result-${results[active].key}` : undefined;

  return (
    <FullScreenDialog
      open={open}
      onClose={() => setOpen(false)}
      onOpen={() => {
        setQ("");
        setActive(0);
        requestAnimationFrame(() => input.current?.focus());
      }}
      backdropClose
      className="m-0 h-dvh max-h-none w-full max-w-none bg-card p-0 text-ink backdrop:bg-black/40 sm:mx-auto sm:mt-[12vh] sm:h-auto sm:max-h-[70vh] sm:max-w-xl sm:rounded-2xl sm:shadow-float"
      label={t.common.search}
    >
      {open && (
        <div className="flex h-full max-h-[inherit] flex-col pt-[env(safe-area-inset-top)] sm:max-h-[70vh]">
          <div className="flex items-center gap-2 border-b border-line px-4">
            <Search size={18} className="shrink-0 text-ink-3" />
            <input
              ref={input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) {
                  if (e.key === "Enter") e.preventDefault();
                  return;
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActive((a) => Math.min(a + 1, results.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActive((a) => Math.max(a - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  go(results[active]);
                }
              }}
              placeholder={t.shell.search.placeholder}
              className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-3"
              aria-label={t.common.search}
              role="combobox"
              aria-autocomplete="list"
              aria-controls="search-results"
              aria-expanded={results.length > 0}
              aria-activedescendant={activeId}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
            />
            {/* 44px tall on a phone, like the controls beside it; the laptop's Esc hint stays small. */}
            <button onClick={() => setOpen(false)} className="btn btn-ghost btn-sm min-h-11 shrink-0 sm:min-h-0">
              <span className="sm:hidden">{t.common.cancel}</span>
              <kbd className="hidden font-sans text-xs sm:inline">Esc</kbd>
            </button>
          </div>
          <p role="status" className="sr-only">
            {t.shell.search.resultCount(results.length)}
          </p>
          <ul ref={list} id="search-results" className="flex-1 overflow-y-auto overscroll-contain p-2" role="listbox" aria-label={t.shell.search.results}>
            {results.length === 0 && (
              <li className="px-3 py-10 text-center text-sm text-ink-3">{q.trim() ? t.shell.search.noMatch(q) : t.shell.search.typeToSearch}</li>
            )}
            {results.map((r, i) => (
              <Fragment key={r.key}>
              {r.group && r.group !== results[i - 1]?.group && (
                <li role="presentation" className="subhead px-3 pt-3 pb-1 first:pt-1">
                  {r.group}
                </li>
              )}
              <li
                  id={`search-result-${r.key}`}
                  role="option"
                  aria-selected={i === active}
                  data-idx={i}
                  onClick={() => go(r)}
                  onMouseMove={() => active !== i && setActive(i)}
                  className={clsx("flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left", i === active && "bg-sunken")}
                >
                  <ResultIcon r={r} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]" title={r.title} lang={r.titleLang}>
                      {r.title}
                    </span>
                    {r.sub && <span className="block truncate text-xs text-ink-3">{r.sub}</span>}
                  </span>
                  {i === active && <CornerDownLeft size={14} className="hidden shrink-0 text-ink-3 sm:block" />}
              </li>
              </Fragment>
            ))}
          </ul>
        </div>
      )}
    </FullScreenDialog>
  );
}

function ResultIcon({ r }: { r: Result }) {
  const base = "grid size-8 shrink-0 place-items-center rounded-lg bg-sunken text-ink-3";
  if (r.type === "section") {
    const Icon = SEARCH_NAV_ITEMS.find((n) => n.to === r.href)?.icon ?? FileText;
    return (
      <span className={base}>
        <Icon size={16} />
      </span>
    );
  }
  if (r.type === "day")
    return (
      <span className={base}>
        <CalendarDays size={16} />
      </span>
    );
  if (r.type === "city")
    return (
      <span className={base}>
        <MapPin size={16} style={{ color: r.color }} />
      </span>
    );
  if (r.type === "item")
    return (
      <span className={base}>
        <span className="size-2.5 rounded-full" style={{ background: r.color }} />
      </span>
    );
  return (
    <span className={base}>
      <FileText size={16} />
    </span>
  );
}
