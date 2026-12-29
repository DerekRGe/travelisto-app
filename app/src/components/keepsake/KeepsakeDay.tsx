/**
 * One trip day in the Keepsake, as it happened: the stops a traveler marked Went or checked in at (or posted about),
 * in order, with the journal posts and real photos. Stops that were only planned are one quiet line, with no photo.
 * A day with no photos or posts does not say what it lacks: its planned stops are enough (S-F22).
 */
import { Fragment } from "react";
import { Avatar } from "@/components/Avatar";
import { JournalText } from "@/components/journal/JournalText";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { PhotoGrid, type PhotoViewState } from "@/components/keepsake/KeepsakePhotos";
import { t } from "@/i18n";
import { dayNumber, fmtDay } from "@/lib/dates";
import { clockTime } from "@/lib/family-time";
import type { RecapDay } from "@/lib/recap";
import type { JournalPost } from "@/shared/api";
import { tripSettings } from "@/shared/trip-settings";

type Open = (v: PhotoViewState, from: HTMLElement) => void;

function Post({ post, day, open }: { post: JournalPost; day: RecapDay; open: Open }) {
  const mine = day.photos.filter((p) => p.post.id === post.id);
  return (
    <div className="space-y-2">
      <PhotoGrid photos={mine} list={day.photos} open={open} />
      <div className="flex items-start gap-2">
        <Avatar name={post.author} size={24} decorative />
        <div className="min-w-0 flex-1">
          <JournalText text={post.body} lang={post.lang} translations={{ en: post.translated?.en?.body, "es-MX": post.translated?.["es-MX"]?.body }} />
          <p className="text-xs text-ink-3">{t.aftertrip.keepsake.by(post.author)}</p>
        </div>
      </div>
    </div>
  );
}

export function KeepsakeDay({ day, cityLabel, open }: { day: RecapDay; cityLabel: string; open: Open }) {
  const k = t.aftertrip.keepsake;
  const n = dayNumber(day.date);
  const planned = day.planned.map((s) => splitStopTitle(s.title).name);
  return (
    <article className="keepsake-day space-y-4 border-t border-line pt-6" aria-labelledby={`keepsake-${day.date}`} id={`day-${day.date}`}>
      <header className="keepsake-day-head">
        <h3 id={`keepsake-${day.date}`} className="font-display text-lead leading-snug font-medium text-balance sm:text-2xl">
          {day.title}
        </h3>
        <p className="mt-1 text-sm text-ink-3">{[n > 0 ? t.common.dates.dayN(n) : "", fmtDay(day.date), cityLabel].filter(Boolean).join(" · ")}</p>
      </header>

      {day.happened.length > 0 && (
        <section aria-label={k.went}>
          <ol className="space-y-5">
            {day.happened.map((h) => {
              const { name } = splitStopTitle(h.stop.title);
              return (
                <li key={h.stop.key} className="space-y-2">
                  <p className="font-medium text-ink">
                    {name}
                    <span className="ml-2 text-xs font-normal text-ink-3">{h.how === "checkin" && Number.isFinite(h.at) ? k.checkedInAt(clockTime(h.at, tripSettings().timeZone)) : k.wentVia[h.how]}</span>
                  </p>
                  {h.note && <p className="text-sm text-ink-2">{h.note}</p>}
                  {h.posts.map((p) => (
                    <Post key={p.id} post={p} day={day} open={open} />
                  ))}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {day.checkIns.length > 0 && (
        <ul className="space-y-1 text-sm text-ink-2">
          {day.checkIns.map((c) => (
            <li key={c.at}>
              {k.checkedInAt(clockTime(c.at, tripSettings().timeZone))}
              {c.note && <Fragment> · {c.note}</Fragment>}
            </li>
          ))}
        </ul>
      )}

      {day.posts.length > 0 && (
        <div className="space-y-5">
          {day.posts.map((p) => (
            <Post key={p.id} post={p} day={day} open={open} />
          ))}
        </div>
      )}

      {planned.length > 0 && <p className="text-sm text-ink-3">{k.plannedOnly(planned.join(", "))}</p>}
    </article>
  );
}
