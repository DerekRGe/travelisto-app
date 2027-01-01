/** The whole trip as a hanging scroll: a plate for each city, and one thread through all 14 days. */
import { Link } from "react-router";
import { Plate } from "@/components/family/Plate";
import { DaySeal, ThreadItem, type ThreadState } from "@/components/family/Thread";
import { TripRibbon } from "@/components/family/TripRibbon";
import { DayPostCount } from "@/components/journal/DayPostCount";
import { useCityLabel } from "@/lib/journal-labels";
import { DaysViewSwitch, useDaysView } from "@/components/itinerary/DaysView";
import { TripCalendar } from "@/components/itinerary/TripCalendar";
import { WeatherChip } from "@/components/itinerary/Weather";
import { PageHeader } from "@/components/PageHeader";
import { LoadError } from "@/components/LoadError";
import { PhotoCredits } from "@/components/Photo";
import { OptionalPhotos, type PhotoAvailability, usePhotoAvailability } from "@/components/OptionalPhotos";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { Skeleton } from "@/components/Skeleton";
import { StalePlanNotice } from "@/components/StalePlanNotice";
import { LEG_ICON, legLabel } from "@/components/transport/legs";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { fmtDay } from "@/lib/dates";
import { useHashAnchor } from "@/lib/hash-anchor";
import { chapterRange, leadRef, legBetween, photoRefs, tripChapters } from "@/lib/family-chapters";
import { imageFor } from "@/lib/images";
import { cityName, useCities } from "@/lib/items";
import { scrollBehavior } from "@/lib/motion";
import { countdown, useToday } from "@/lib/trip";
import type { ContentBundle, Day } from "@/shared/schema";

const DAY_NODE = "2.75rem";
const dayId = (date: string) => `day-${date}`;

const dayPhotos = (data: ContentBundle, day: Day) => photoRefs(data, day).slice(0, 3).flatMap((ref) => imageFor(data, ref) ?? []);

function DayRow({ data, day, today, last, availability }: { data: ContentBundle; day: Day; today: string; last: boolean; availability: PhotoAvailability }) {
  const state: ThreadState = day.date === today ? "now" : day.date < today ? "done" : "next";
  const photos = dayPhotos(data, day);
  return (
    <ThreadItem id={dayId(day.date)} state={state} last={last} nodeWidth={DAY_NODE} node={<DaySeal state={state} n={Number(day.date.slice(8))} />}>
      <Link to={`/itinerary/${day.date}`} className="group block" aria-current={day.date === today ? "date" : undefined}>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
          {fmtDay(day.date)}
          {day.date === today && <span className="font-semibold text-accent">{t.family.clock.todayInCountry}</span>}
          <WeatherChip date={day.date} city={day.city} />
        </span>
        <span className="mt-0.5 block font-display text-xl leading-snug font-medium text-ink text-balance group-hover:text-accent">{day.title}</span>
        <DayPostCount date={day.date} className="mt-0.5 block text-sm text-ink-3" />
        {photos.length > 0 && (
          <OptionalPhotos photos={photos} availability={availability} className="grid grid-cols-3 gap-1.5 pt-3 sm:gap-2" photoClassName="aspect-square rounded-lg sm:aspect-[4/3]" />
        )}
      </Link>
    </ThreadItem>
  );
}

export default function FamilyDaysPage() {
  const { data, status, reload } = useContent();
  const cities = useCities();
  const cityLabel = useCityLabel();
  const today = useToday();
  const [view, setView] = useDaysView();
  useHashAnchor(!!data);
  // One list of credits for the whole page, of the photos that are really showing.
  const photos = [...new Map((data?.days ?? []).flatMap((d) => dayPhotos(data!, d)).map((p) => [p.file, p])).values()];
  const availability = usePhotoAvailability(photos);
  if (!data) return status === "error" ? <LoadError onRetry={reload} /> : <Skeleton className="h-96" />;
  // A new trip has no days yet: say so once, with no count of "0 days" and no ribbon (S-F26).
  if (data.days.length === 0)
    return (
      <>
        <PageHeader word="itinerary" title={t.shell.nav.itinerary.label} phoneLede="line" meta={<DaysViewSwitch value={view} onChange={setView} />} />
        {view === "calendar" ? <TripCalendar className="mt-6" /> : <RoleEmptyState words={t.empty.days} />}
      </>
    );
  const chapters = tripChapters(data);
  const f = t.family.days;
  const during = countdown(today).phase === "during";
  return (
    <>
      <PageHeader
        word="itinerary"
        title={t.shell.nav.itinerary.label}
        lede={`${f.title(data.days.length, chapters.length)}. ${f.lede}`}
        phoneLede="line"
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <DaysViewSwitch value={view} onChange={setView} />
            {during && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => document.getElementById(dayId(today))?.scrollIntoView({ behavior: scrollBehavior() })}>
                {f.jump}
              </button>
            )}
          </span>
        }
      />
      <StalePlanNotice className="mb-3" />
      {view === "calendar" ? (
        <TripCalendar className="mt-6" />
      ) : (
      <>
      <TripRibbon data={data} today={today} />
      <div className="mt-8 space-y-10 lg:mt-10 lg:space-y-14">
        {chapters.map((c, i) => {
          const city = cityName(cities, c.city);
          const next = chapters[i + 1];
          const leg = next && legBetween(data, c, next);
          const LegIcon = leg && LEG_ICON[leg.kind];
          const state: ThreadState = c.days.at(-1)!.date < today ? "done" : "next";
          return (
            // A city the route comes back to (first and last night) has two chapters: the link to it goes to the first, and an id is used once.
            <section key={c.city + c.days[0].date} id={chapters.findIndex((x) => x.city === c.city) === i ? c.city : `${c.city}-${c.days[0].date}`} className="scroll-mt-20 lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start lg:gap-10">
              <Plate
                photo={imageFor(data, leadRef(data, c.days, c.city)?.ref)}
                zh={city.zh}
                seal={String(i + 1)}
                title={cityLabel(c.city).name}
                sub={chapterRange(c)}
                className="-mx-4 mb-6 aspect-[16/10] sm:mx-0 sm:rounded-2xl lg:sticky lg:top-8 lg:mb-0 lg:aspect-[3/4]"
              />
              <ol>
                {c.days.map((d, j) => (
                    <DayRow key={d.date} data={data} day={d} today={today} last={j === c.days.length - 1 && !leg} availability={availability} />
                ))}
                {leg && LegIcon && next && (
                  <ThreadItem state={state} nodeWidth={DAY_NODE} last node={<span className="relative z-10 grid size-11 place-items-center rounded-full bg-paper text-ink-2"><LegIcon size={18} aria-hidden /></span>}>
                    <p className="pt-2.5 text-sm text-ink-2">
                      <span className="font-semibold text-ink">{legLabel(leg.kind)}</span> {[leg.number, leg.duration].filter(Boolean).join(" · ")}
                      <span className="text-ink-3"> · {cityLabel(c.city).name} → {cityLabel(next.city).name}</span>
                    </p>
                  </ThreadItem>
                )}
              </ol>
            </section>
          );
        })}
      </div>
      <PhotoCredits photos={photos.filter((p) => !availability.gone.has(p.file))} className="mt-8" />
      </>
      )}
    </>
  );
}
