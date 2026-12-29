/** One day for family: sights, meals, flights and trains, with both clocks, and what the travelers wrote. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { Link, useParams } from "react-router";
import { JournalPostCard } from "@/components/family/JournalPostCard";
import { Plate } from "@/components/family/Plate";
import { DayThread } from "@/components/family/Thread";
import { Tonight } from "@/components/family/Tonight";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { LoadError } from "@/components/LoadError";
import { Skeleton } from "@/components/Skeleton";
import { StalePlanNotice } from "@/components/StalePlanNotice";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { useFamilyAirports } from "@/lib/family-airports";
import { fmtDay } from "@/lib/dates";
import { useHashAnchor } from "@/lib/hash-anchor";
import { leadRef, placeDayPosts } from "@/lib/family-chapters";
import { buildRecapDays, recapDay, sharedPosts } from "@/lib/recap";
import { planEvents, stopsOn } from "@/lib/family-time";
import { usePresence } from "@/lib/family-presence";
import { usePhase } from "@/lib/phase";
import { imageFor } from "@/lib/images";
import { cityName, useCities } from "@/lib/items";
import { useJournal } from "@/lib/journal";
import { usePeople } from "@/lib/people";
import NotFoundPage from "./NotFoundPage";

export default function FamilyDayPage() {
  const { date } = useParams();
  const { data, status, reload } = useContent();
  const cities = useCities();
  const airports = useFamilyAirports(data);
  const events = useMemo(() => (data ? planEvents(data, airports) : []), [data, airports]);
  const { viewer, accountGeneration } = usePeople();
  const journal = useJournal({ owner: viewer?.email, role: viewer?.role, generation: accountGeneration });
  const presence = usePresence();
  const phase = usePhase();
  useHashAnchor(!!data);
  if (!data) return status === "error" ? <LoadError onRetry={reload} /> : <Skeleton className="h-96" />;
  const i = data.days.findIndex((d) => d.date === date);
  const day = data.days[i];
  if (!day) return <NotFoundPage />;
  // After the trip: what happened (a Went mark, a check-in or a post) with the travelers' own photos; the rest is one
  // quiet "Planned" line. No stock photo of the plan stands in for a trip photo.
  const over = phase.mode === "after";
  const recap = over ? buildRecapDays([recapDay(day)], presence, sharedPosts(journal.posts))[0] : undefined;
  const happened = new Set(recap?.happened.map((h) => h.stop.key));
  const stops = stopsOn(events, day.date).filter((s) => !over || (!!s.key && happened.has(s.key)));
  const lead = over ? undefined : leadRef(data, [day]);
  const { onStop, rest: posts } = placeDayPosts(journal.posts ?? [], stops, day.date);
  const planned = recap?.planned.map((s) => splitStopTitle(s.title).name) ?? [];
  const before = data.days[i - 1];
  const after = data.days[i + 1];
  const f = t.family.day;
  return (
    <>
      <StalePlanNotice className="mb-3" />
      <Link to="/itinerary" className="hit mb-3 inline-block text-sm text-ink-2 underline lg:mb-5">
        {f.back}
      </Link>
      {lead && <Plate photo={imageFor(data, lead.ref)} zh={cityName(cities, lead.city).zh} priority className="-mx-4 mb-5 aspect-[16/10] sm:mx-0 sm:mb-7 sm:aspect-[21/9] sm:rounded-2xl" />}
      <PageHeader title={day.title} meta={f.tripDate(fmtDay(day.date))} lede={day.summary} />
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start lg:gap-12">
        <div className="space-y-5">
          {/* The planned-times note is said once, on Now; after the trip the day says which stops are only the plan. */}
          {over && stops.length > 0 && <p className="text-sm text-ink-3">{t.aftertrip.family.over}</p>}
          {stops.length > 0 && <DayThread stops={stops} presence={presence} photoFor={over ? undefined : (s) => imageFor(data, s.ref)} postsFor={(s) => onStop.get(s) ?? []} />}
          {posts.length > 0 && (
            <section className="space-y-3">
              <SectionTitle>{f.fromTravelers}</SectionTitle>
              {posts.map((p) => (
                <JournalPostCard key={p.id} post={p} />
              ))}
            </section>
          )}
          {over && planned.length > 0 && <p className="text-sm text-ink-3">{t.aftertrip.keepsake.plannedOnly(planned.join(", "))}</p>}
        </div>
        <aside className="border-t border-line pt-5 lg:sticky lg:top-8 lg:border-t-0 lg:pt-0">
          <Tonight data={data} day={day} />
        </aside>
      </div>
      <nav aria-label={f.otherDays} className="mt-8 flex justify-between gap-3 border-t border-line pt-4 text-sm font-medium text-ink-2">
        {before ? (
          <Link to={`/itinerary/${before.date}`} className="press inline-flex min-h-11 items-center gap-1">
            <ChevronLeft size={16} aria-hidden /> {fmtDay(before.date)}
          </Link>
        ) : (
          <span />
        )}
        {after && (
          <Link to={`/itinerary/${after.date}`} className="press inline-flex min-h-11 items-center gap-1">
            {fmtDay(after.date)} <ChevronRight size={16} aria-hidden />
          </Link>
        )}
      </nav>
    </>
  );
}
