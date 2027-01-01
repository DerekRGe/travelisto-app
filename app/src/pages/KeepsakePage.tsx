/**
 * /keepsake: the trip as it happened (post-trip F6). Visible to travelers and family once the trip is over; before
 * that the address goes Home. It holds nothing private: no money, bookings, votes, comments or travelers-only posts,
 * so everything on it comes from what family may already read (the plan they are served, shared journal posts, and
 * /api/presence). "Happened" means a traveler marked the stop Went, checked in, or posted about it that day
 * (lib/recap.ts); stops with none of those are a quiet "Planned:" line, with no photo.
 *
 * Prints cleanly (index.css `.keepsake` print rules): no navigation, photos kept whole.
 */
import { Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Avatar } from "@/components/Avatar";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { Skeleton } from "@/components/Skeleton";
import { KeepsakeDay } from "@/components/keepsake/KeepsakeDay";
import { KeepsakeGallery } from "@/components/keepsake/KeepsakeGallery";
import { KeepsakeViewer, type PhotoViewState } from "@/components/keepsake/KeepsakePhotos";
import { Segmented } from "@/components/ui/Segmented";
import { locale, t } from "@/i18n";
import { fmtDate } from "@/lib/dates";
import { cityName, useCities } from "@/lib/items";
import { nightsOf } from "@/lib/nights";
import { sleepOrder } from "@/shared/nights";
import { usePhase } from "@/lib/phase";
import { buildRecapDays, tripNumbers } from "@/lib/recap";
import { track } from "@/lib/track";
import { useRecap } from "@/lib/use-recap";
import { rosterNames } from "@/lib/roster";

type View = "story" | "photos";

export default function KeepsakePage() {
  const { mode } = usePhase();
  if (mode !== "after") return <Navigate to="/" replace />;
  return <Keepsake />;
}

function Keepsake() {
  const r = useRecap();
  const cities = useCities();
  const [params] = useSearchParams();
  const [view, setView] = useState<View>(params.get("view") === "photos" ? "photos" : "story"); // Home's photo mosaic opens the gallery
  const [viewing, setViewing] = useState<PhotoViewState | null>(null);
  const opener = useMemo(() => ({ current: null as HTMLElement | null }), []);
  const k = t.aftertrip.keepsake;
  const days = useMemo(() => buildRecapDays(r.days, r.presence, r.shared), [r.days, r.presence, r.shared]);
  // Nothing went, nobody posted, no photo: the days would be identical headings over nothing (S-F22).
  const written = days.some((d) => d.happened.length > 0 || d.checkIns.length > 0 || d.posts.length > 0);
  const numbers = useMemo(() => tripNumbers(r.days, r.presence, r.shared), [r.days, r.presence, r.shared]);
  if (!r.data) return r.status === "error" ? <LoadError onRetry={r.reload} /> : <Skeleton className="h-96" />;
  const names = new Intl.ListFormat(locale(), { style: "long", type: "conjunction" });
  // The places we slept, in the order of the first night there: the map's numbers (src/shared/nights.ts).
  const route = sleepOrder(nightsOf(r.data).runs);
  const open = (v: PhotoViewState, from: HTMLElement) => {
    opener.current = from;
    track("keepsake.photo");
    setViewing(v);
  };
  // One line of the numbers that are not zero (O-F33, S-F22): the page opens with what happened, never with what didn't.
  const counts = (
    [
      [numbers.days, k.numbers.days],
      [numbers.cities, k.numbers.cities],
      [numbers.went, k.numbers.stops],
      [numbers.photos, k.numbers.photos],
      [numbers.posts, k.numbers.posts],
    ] as const
  ).flatMap(([n, say]) => (n > 0 ? [say(n)] : []));
  return (
    <div className="keepsake space-y-8">
      <PageHeader
        word="keepsake"
        title={t.shell.nav.keepsake.label}
        lede={k.lede}
        actions={
          <button type="button" className="btn btn-secondary print:hidden" onClick={() => window.print()}>
            <Printer size={16} aria-hidden /> {k.printAction}
          </button>
        }
      />

      <section aria-label={t.shell.nav.keepsake.label} className="keepsake-cover space-y-4 rounded-2xl bg-sunken p-5 sm:p-8">
        <div>
          {route.length > 0 && (
            <p className="font-display text-display leading-tight font-medium text-balance">
              {route.map((c) => cityName(cities, c).en).join(" → ")}
            </p>
          )}
          <p className="mt-1 text-copy text-ink-2">
            {fmtDate(r.data.trip.start)} – {fmtDate(r.data.trip.end, true)}
          </p>
          {counts.length > 0 && <p className="mt-1 text-copy text-ink-2 tabular-nums">{names.format(counts)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex -space-x-1.5">
            {rosterNames().map((n) => (
              <Avatar key={n} name={n} size={32} decorative />
            ))}
          </span>
          <p className="text-copy text-ink-2">
            <span className="sr-only">{k.travelers}: </span>
            {names.format(rosterNames())}
          </p>
        </div>
      </section>

      {!written ? (
        <RoleEmptyState
          words={t.empty.keepsake}
          step={(label) => (
            <Link to="/journal" className="btn btn-secondary print:hidden">
              {label}
            </Link>
          )}
        />
      ) : (
        <>
      <Segmented label={k.views.label} value={view} onChange={setView} options={[{ id: "story", label: k.views.story }, { id: "photos", label: k.views.photos }]} className="print:hidden" />

      {view === "story" ? (
        <div className="space-y-8">
          {days.map((d) => (
            <KeepsakeDay key={d.date} day={d} cityLabel={cityName(cities, d.city).en} open={open} />
          ))}
        </div>
      ) : (
        <KeepsakeGallery posts={r.shared} open={open} />
      )}
        </>
      )}

      <KeepsakeViewer
        view={viewing}
        onChange={(i) => setViewing((v) => (v ? { ...v, index: i } : v))}
        onClose={() => {
          setViewing(null);
          setTimeout(() => opener.current?.focus(), 0);
        }}
      />
    </div>
  );
}
