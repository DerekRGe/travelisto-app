/**
 * The travelers' Home after the trip (post-trip A3). It opens on the route we travelled, then what matters now:
 *   1. the route map with "Home again" and the trip in one line (dates, days, cities, km),
 *   2. the trip's own photos (journal photos, spread over the trip; they open the viewer, the rest is in the Keepsake),
 *   3. your balance under them (S-F21: memories first): a card with Mark as paid while someone owes, one line when
 *      settled; and family waiting for my approval under it, as in every phase: relatives still get added after the
 *      trip (the Keepsake is for them), and nothing else tells a traveler,
 *   4. the trip city by city, 5. the rest of the numbers, 6. days with nothing in the journal, 7. what family said,
 *   then quiet links to the archive.
 * No booking prompts and nothing to react to: the trip is over. The numbers include money, so this is for travelers only.
 */
import clsx from "clsx";
import { tripSettings } from "@/shared/trip-settings";
import { Check, ChevronRight, Images } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { Link } from "react-router";
import { PageWord } from "@/components/PageWord";
import { FamilyRequests } from "@/components/home/Family";
import { RouteHeroMap } from "@/components/home/RouteHeroMap";
import { KeepsakeViewer, type PhotoViewState } from "@/components/keepsake/KeepsakePhotos";
import { journalPhotoAlt } from "@/components/family/JournalPhotoViewer";
import { SectionTitle } from "@/components/PageHeader";
import { PhotoButton } from "@/components/journal/PhotoButton";
import { Skeleton } from "@/components/Skeleton";
import { DOCUMENTS } from "@/app/nav";
import { t } from "@/i18n";
import { fmtDay, fmtRange } from "@/lib/dates";
import { citySlug, cityName, routeCities, useCities } from "@/lib/items";
import { useTripJourney } from "@/lib/trip-journey";
import { useJournalActivity } from "@/lib/journal-social";
import { usePhase } from "@/lib/phase";
import { buildRecapDays, coverPhoto, daysWithoutPosts, photosInOrder, spreadPhotos, tripChapters, tripNumbers, type RecapPhoto, type TripChapter, type TripNumbers } from "@/lib/recap";
import { useSettleUp } from "@/lib/settle-up";
import { useToday } from "@/lib/trip";
import { useRecap } from "@/lib/use-recap";
import { nightsOf, placeOfDay } from "@/lib/nights";

const a = () => t.aftertrip.home;
const photoSrc = (id: string) => `/api/journal/photos/${id}`;

// ------------------------------------------------------------------ hero
/** The whole route, drawn as travelled (RouteHeroMap fills every stop once the last stay is over), under "Home again". */
function Hero({ nums, top }: { nums: TripNumbers | null; top?: ReactNode }) {
  const r = useRecap();
  const route = routeCities(useCities());
  const journey = useTripJourney();
  const today = useToday();
  const trip = r.data?.trip;
  return (
    <div className="relative isolate">
      <div className="home-backdrop" aria-hidden />
      {top}
      <RouteHeroMap route={route} journey={journey} today={today} className="-mx-4 -mt-4 h-[26.25rem] sm:-mx-6 lg:mx-0 lg:mt-0 lg:h-[23.75rem]">
        <div className="route-hero-text px-4 pt-5 sm:px-6 sm:pt-7 lg:px-2 @min-[720px]:pt-0">
          <h1 className="font-display text-hero leading-none font-medium tracking-tight text-balance sm:text-5xl">
            <PageWord page="home-after" />
            {a().heading}
          </h1>
          {trip && nums ? (
            <p className="mt-2.5 text-sm text-ink-2 tabular-nums">
              <span className="font-medium text-ink">
                {fmtRange(trip.start, trip.end)} {trip.end.slice(0, 4)}
              </span>
              <span className="text-ink-3"> · </span>
              {a().summary(nums.days, nums.cities, nums.km)}
            </p>
          ) : (
            <Skeleton className="mt-3 h-5 w-2/3 max-w-72" />
          )}
        </div>
      </RouteHeroMap>
    </div>
  );
}

// ------------------------------------------------------------------ balance
/**
 * Under the Keepsake, not above it (S-F21): the phase is memories first. Settled, it is one quiet line; the card is
 * kept only while someone owes me or I owe someone.
 */
function Balance() {
  const s = useSettleUp();
  const b = a().balance;
  if (!s.loaded) return <Skeleton className="h-11" />;
  // Who owes whom cannot be worked out yet (Q.3): said in words, never "settled".
  if (s.transfers === null)
    return (
      <section aria-label={b.title} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
        <p>{t.money.dash.settleUnavailable}</p>
        <Link to="/spend" className="press inline-flex min-h-11 items-center gap-1 font-medium underline underline-offset-2 hover:text-ink">
          {b.openSpend} <ChevronRight size={14} aria-hidden />
        </Link>
      </section>
    );
  const mine = s.transfers.filter((tf) => tf.from === s.me || tf.to === s.me);
  if (mine.length === 0)
    return (
      <section aria-label={b.title} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
        <p>{b.settledLine}</p>
        <Link to="/spend" className="press inline-flex min-h-11 items-center gap-1 font-medium underline underline-offset-2 hover:text-ink">
          {b.openSpend} <ChevronRight size={14} aria-hidden />
        </Link>
      </section>
    );
  return (
    <section aria-label={b.title} className="card space-y-3 p-5">
      <h2 className="subhead">{b.title}</h2>
      <ul className="divide-y divide-line">
        {mine.map((tf) => (
          <li key={`${tf.from}-${tf.to}`} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <p className="min-w-0 font-display text-xl leading-snug font-medium text-balance">{tf.from === s.me ? b.youOwe(s.label(tf.to), s.money(tf.amount)) : b.owesYou(s.label(tf.from), s.money(tf.amount))}</p>
            {s.canMark && (
              <button type="button" className="btn btn-secondary" onClick={() => void s.markPaid(tf)}>
                <Check size={16} aria-hidden /> {t.money.spend.markPaid}
              </button>
            )}
          </li>
        ))}
      </ul>
      <Link to="/spend" className="press inline-flex min-h-11 items-center gap-1 text-sm font-medium text-ink-2 underline underline-offset-2">
        {b.openSpend} <ChevronRight size={14} aria-hidden />
      </Link>
    </section>
  );
}

// ------------------------------------------------------------------ photos
/** One photo of the mosaic. A photo that fails to load leaves its tile as a quiet blank, so the mosaic keeps its shape. */
function Tile({ photo, className, onOpen }: { photo: RecapPhoto; className?: string; onOpen: (el: HTMLElement) => void }) {
  const [broken, setBroken] = useState(false);
  const caption = photo.post.captions?.[photo.id];
  return (
    <button
      type="button"
      className={`press relative block min-h-0 overflow-hidden bg-sunken ${className ?? ""}`}
      aria-label={t.aftertrip.keepsake.openPhoto(journalPhotoAlt(caption, photo.post.author, 0, 1))}
      onClick={(e) => onOpen(e.currentTarget)}
    >
      {!broken && <img src={photoSrc(photo.id)} alt="" loading="lazy" onError={() => setBroken(true)} className="absolute inset-0 size-full object-cover" />}
    </button>
  );
}

/** How many photos the mosaic shows, and its shape, for the photos there are. */
function mosaic(n: number): { show: number; grid: string; first: string } {
  if (n >= 5) return { show: 5, grid: "grid-cols-4 grid-rows-2 aspect-[2/1] sm:aspect-[5/2]", first: "col-span-2 row-span-2" };
  if (n >= 3) return { show: 3, grid: "grid-cols-3 grid-rows-2 aspect-[3/2] sm:aspect-[2/1]", first: "col-span-2 row-span-2" };
  if (n === 2) return { show: 2, grid: "grid-cols-2 aspect-[2/1] sm:aspect-[5/2]", first: "" };
  return { show: 1, grid: "grid-cols-1 aspect-[16/9] sm:aspect-[5/2]", first: "" };
}

/**
 * The trip's own photos: a few spread over the whole trip, opening the journal viewer on every photo in trip order.
 * The last tile says how many more there are and opens them all in the Keepsake. With no photos yet, the Keepsake row.
 */
function TripPhotos({ all, loading }: { all: RecapPhoto[]; loading: boolean }) {
  const p = a().photos;
  const [viewing, setViewing] = useState<PhotoViewState | null>(null);
  const opener = useMemo(() => ({ current: null as HTMLElement | null }), []);
  const m = mosaic(all.length);
  const shown = useMemo(() => spreadPhotos(all, m.show), [all, m.show]);
  if (loading) return <Skeleton className="aspect-[2/1] sm:aspect-[5/2]" />;
  if (all.length === 0)
    return (
      <Link to="/keepsake" className="card press group flex min-h-20 items-center gap-3.5 p-4">
        <span className="grid size-[44px] shrink-0 place-items-center rounded-full bg-sunken text-accent" aria-hidden>
          <Images size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-ink">{t.shell.nav.keepsake.label}</span>
          <span className="mt-0.5 block text-sm leading-snug text-ink-2">{a().keepsakeBody}</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-ink-3" aria-hidden />
      </Link>
    );
  const more = all.length - shown.length;
  const open = (photo: RecapPhoto, el: HTMLElement) => {
    opener.current = el;
    setViewing({ list: all, index: Math.max(0, all.findIndex((x) => x.id === photo.id)) });
  };
  return (
    <section aria-label={p.title}>
      <SectionTitle
        aside={
          <Link to="/keepsake" className="press inline-flex min-h-11 items-center gap-1 font-medium text-ink-2 underline underline-offset-2 hover:text-ink">
            {p.openKeepsake}
          </Link>
        }
      >
        {p.title}
      </SectionTitle>
      <div className={`grid gap-1 overflow-hidden rounded-2xl ${m.grid}`}>
        {shown.map((photo, i) => {
          const last = i === shown.length - 1 && more > 0;
          if (!last) return <Tile key={photo.id} photo={photo} className={i === 0 ? m.first : undefined} onOpen={(el) => open(photo, el)} />;
          return (
            <Link key={photo.id} to="/keepsake?view=photos" className="press group relative block min-h-0 overflow-hidden bg-sunken">
              <img src={photoSrc(photo.id)} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
              <span className="absolute inset-0 grid place-items-center bg-black/50 px-2 text-center text-sm leading-tight font-semibold text-white transition-colors duration-(--motion-fast) group-hover:bg-black/60">
                {p.seeAll(all.length)}
              </span>
            </Link>
          );
        })}
      </div>
      <KeepsakeViewer
        view={viewing}
        onChange={(i) => setViewing((v) => (v ? { ...v, index: i } : v))}
        onClose={() => {
          setViewing(null);
          setTimeout(() => opener.current?.focus(), 0);
        }}
      />
    </section>
  );
}

// ------------------------------------------------------------------ city by city
/**
 * A chapter's picture: its best photo, else the city's local name, else its initial, like a seal (S-F20). An empty local
 * name counts as none: the tile is never blank.
 */
function Cover({ chapter, name, zh }: { chapter: TripChapter; name: string; zh?: string }) {
  const [broken, setBroken] = useState(false);
  const photo = coverPhoto(chapter.photos);
  if (photo && !broken)
    return <img src={photoSrc(photo.id)} alt="" loading="lazy" onError={() => setBroken(true)} className="size-16 shrink-0 rounded-xl bg-sunken object-cover" />;
  const local = zh?.trim();
  return (
    <span
      lang={local ? tripSettings().localScript?.lang : undefined}
      data-cover-mark=""
      className={clsx("grid size-16 shrink-0 place-items-center rounded-xl border border-line bg-sunken font-display text-display leading-none font-medium text-accent", local && "zh")}
      aria-hidden
    >
      {local || (name.trim() || chapter.city).slice(0, 1).toUpperCase()}
    </span>
  );
}

function Chapters({ chapters }: { chapters: TripChapter[] }) {
  const cities = useCities();
  const c = a().chapters;
  if (chapters.length === 0) return null;
  return (
    <section aria-label={c.title}>
      <SectionTitle>{c.title}</SectionTitle>
      <ol className="grid border-b border-line sm:grid-cols-2 sm:gap-x-8">
        {chapters.map((ch) => {
          const name = cityName(cities, ch.city);
          // The nights slept in this city (the day files' hotels, src/shared/stays.ts) and their dates, else the days filed under it.
          const stays = cities.find((x) => x.slug === citySlug(ch.city))?.stays ?? [];
          const nights = stays.reduce((n, s) => n + s.nights, 0);
          const when = nights
            ? `${stays.map((s) => fmtRange(s.checkIn, s.checkOut)).join(", ")} · ${t.home.routeMap.nights(nights)}`
            : `${fmtRange(ch.from, ch.to)} · ${c.days(ch.days)}`;
          return (
            <li key={ch.city} className="border-t border-line">
              <Link to={`/itinerary/${ch.from}`} className="press group flex min-h-20 items-center gap-4 py-3">
                <Cover chapter={ch} name={name.en} zh={name.zh} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate font-display text-xl leading-tight font-medium text-ink">{name.en}</span>
                    {/* Beside a photo only: with no photo the cover already is the local name. */}
                    {name.zh && ch.photos.length > 0 && (
                      <span lang={tripSettings().localScript?.lang} className="zh shrink-0 text-sm text-ink-3">
                        {name.zh}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-sm text-ink-2 tabular-nums">
                    {when}
                  </span>
                  <span className="block text-sm text-ink-3 tabular-nums">
                    {[ch.went > 0 && c.stops(ch.went), ch.photos.length > 0 && c.photos(ch.photos.length)].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <ChevronRight size={18} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

// ------------------------------------------------------------------ numbers
function Numbers({ nums }: { nums: TripNumbers | null }) {
  const s = useSettleUp();
  const n = a().numbers;
  if (!nums) return <Skeleton className="h-24" />;
  const rows: [string, string][] = [
    // A figure of 0 says nothing (nobody marked stops Went, nothing posted yet): leave it out rather than look like an empty trip.
    ...(nums.went ? [[n.went, String(nums.went)] as [string, string]] : []),
    ...(nums.skipped ? [[n.skipped, String(nums.skipped)] as [string, string]] : []),
    ...(nums.photos ? [[n.photos, String(nums.photos)] as [string, string]] : []),
    ...(nums.posts ? [[n.posts, String(nums.posts)] as [string, string]] : []),
    // An unknown total (Q.3: a spend with no exchange rate yet) is left out, never shown as 0.
    ...(s.loaded && (s.spent ?? 0) > 0 ? [[n.spent, s.whole(s.perPerson)] as [string, string]] : []),
  ];
  if (rows.length === 0) return null;
  return (
    <section aria-label={n.title}>
      <SectionTitle>{n.title}</SectionTitle>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:flex sm:gap-0 sm:divide-x sm:divide-line">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse sm:flex-1 sm:px-5 sm:first:pl-0 sm:last:pr-0">
            <dt className="mt-1 text-sm text-ink-2">{label}</dt>
            <dd className="font-display text-display leading-none font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {s.loaded && (s.spent ?? 0) > 0 && <p className="mt-3 text-xs text-ink-3">{n.spentNote}</p>}
    </section>
  );
}

// ------------------------------------------------------------------ finish the story
const FIRST = 4;

function FinishStory() {
  const r = useRecap();
  const phase = usePhase();
  const [all, setAll] = useState(false);
  const s = a().story;
  const missing = useMemo(() => daysWithoutPosts(r.days, r.posts ?? [], phase.end), [r.days, r.posts, phase.end]);
  if (!r.loaded) return null;
  if (missing.length === 0)
    return (
      <section aria-label={s.title}>
        <SectionTitle>{s.title}</SectionTitle>
        <p className="text-sm text-ink-2">{s.complete}</p>
      </section>
    );
  const shown = all ? missing : missing.slice(0, FIRST);
  return (
    <section aria-label={s.title}>
      <SectionTitle>{s.title}</SectionTitle>
      <p className="mb-3 text-sm text-ink-2">{s.lede}</p>
      <ul className="card divide-y divide-line overflow-hidden">
        {shown.map((date) => (
          <li key={date} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
            <span className="min-w-0 text-copy text-ink">{s.nothingYet(fmtDay(date))}</span>
            <PhotoButton date={date} label={s.add} />
          </li>
        ))}
      </ul>
      {missing.length > FIRST && (
        <button type="button" className="btn btn-ghost mt-1 min-h-11 text-sm" onClick={() => setAll((x) => !x)}>
          {all ? s.showLess : s.showMore(missing.length - FIRST)}
        </button>
      )}
    </section>
  );
}

function FamilyActivity() {
  const r = useRecap();
  const act = useJournalActivity({ enabled: !!r.people.viewer && !r.people.viewer.preview });
  const m = a().activity;
  if (!act.total) return null;
  const parts = [act.newPosts > 0 && m.posts(act.newPosts), act.reactions > 0 && m.reactions(act.reactions), act.replies > 0 && m.replies(act.replies)].filter(Boolean);
  return (
    <Link to="/journal" className="card press flex min-h-16 items-center gap-3 p-4">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">{m.title}</span>
        <span className="block text-copy text-ink-2">{parts.join(" · ")}</span>
      </span>
      <span className="text-sm font-medium text-ink-2">{m.read}</span>
      <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
    </Link>
  );
}

export function HomeAfter({ top }: { top?: ReactNode }) {
  const h = a();
  const r = useRecap();
  const posts = r.posts;
  const nums = useMemo(() => (r.data ? tripNumbers(r.days, r.presence, posts ?? [], r.data.transport) : null), [r.data, r.days, r.presence, posts]);
  // City by city: the days grouped by where we slept (src/shared/nights.ts), as Days and the map group them.
  const chapters = useMemo(() => {
    const nights = nightsOf(r.data);
    return tripChapters(buildRecapDays(r.days, r.presence, posts ?? []), (date) => placeOfDay(nights, date));
  }, [r.data, r.days, r.presence, posts]);
  // The Keepsake's photos (no travelers-only posts), so "See all" there finds the same ones.
  const photos = useMemo(() => photosInOrder(r.shared), [r.shared]);
  const archive = [
    // The sidebar and the phone's tabs leave it out after the trip.
    { to: DOCUMENTS, label: t.shell.nav.documents.label },
    { to: "/backlog", label: t.shell.nav.backlog.label },
    { to: "/approvals", label: t.shell.nav.approvals.label },
    { to: "/prepare", label: t.shell.nav.prepare.label },
  ];
  return (
    <div className="space-y-8 sm:space-y-10">
      <Hero nums={nums} top={top} />
      <TripPhotos all={photos} loading={!posts} />
      <Balance />
      <FamilyRequests />
      <Chapters chapters={chapters} />
      <Numbers nums={nums} />
      <FinishStory />
      <FamilyActivity />
      <nav aria-label={h.archive} className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink-3">
        <span>{h.archive}:</span>
        {archive.map((x) => (
          <Link key={x.to} to={x.to} className="press inline-flex min-h-11 items-center underline underline-offset-2 hover:text-ink">
            {x.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
