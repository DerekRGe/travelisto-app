/** The accent thread through the plan, in the map's language: solid where they've been, dotted where they're going. */
import clsx from "clsx";
import type { ReactNode } from "react";
import { JournalPostCard } from "@/components/family/JournalPostCard";
import { StopTime } from "@/components/family/When";
import { clockTime, type PlanEvent } from "@/lib/family-time";
import { NO_PRESENCE, type StopStatus, stopStatus } from "@/lib/family-presence";
import { OptionalPhotos, usePhotoAvailability } from "@/components/OptionalPhotos";
import { PhotoCredits } from "@/components/Photo";
import { splitStopTitle } from "@/components/itinerary/Timeline";
import { stopAnchor } from "@/lib/links";
import type { Photo as PhotoInfo } from "@/lib/images";
import { t } from "@/i18n";
import type { FamilyPresence, JournalPost } from "@/shared/api";

export type ThreadState = "done" | "now" | "next";

export function ThreadItem({ state, node, last, nodeWidth = "1.25rem", id, children }: { state: ThreadState; node: ReactNode; last?: boolean; nodeWidth?: string; id?: string; children: ReactNode }) {
  return (
    <li id={id} className="thread-item relative flex scroll-mt-20 gap-3 sm:gap-4" style={{ "--node": nodeWidth } as React.CSSProperties}>
      {!last && <span className={clsx("thread-line", state === "done" && "thread-line-done")} aria-hidden />}
      <span className="relative flex w-(--node) shrink-0 justify-center">{node}</span>
      <div className="min-w-0 flex-1 pb-7">{children}</div>
    </li>
  );
}

/** Where a day's own node sits: the date as a seal, stamped solid today. */
export function DaySeal({ state, n }: { state: ThreadState; n: number }) {
  return (
    <span className="relative z-10 block size-11">
      {state === "now" && <span className="journey-pulse absolute inset-2.5 rounded-lg bg-accent" aria-hidden />}
      <span className={clsx("relative grid size-full place-items-center rounded-lg font-display text-xl font-medium tabular-nums", state === "done" && "bg-accent-soft text-accent", state === "now" && "bg-accent text-on-accent", state === "next" && "border border-line-strong bg-paper text-ink-2")}>{n}</span>
    </span>
  );
}

const StopDot = ({ state }: { state: ThreadState }) => <span className={clsx("relative z-10 mt-1.5 size-3 rounded-full border-2", state === "next" ? "border-line-strong bg-paper" : "border-accent bg-accent", state === "done" && "opacity-60")} />;

/**
 * What a traveler confirmed about the stop, in words. Never the clock's guess, and nothing while it is only planned:
 * the time column already says when it is planned (O-F29).
 */
export function StatusLine({ stop: s, status }: { stop: PlanEvent; status: StopStatus }) {
  const p = t.family.presence;
  const when = (at: number) => clockTime(at, s.zone);
  if (status.kind === "planned") return null;
  const text =
    status.kind === "skipped"
      ? p.skipped
      : status.kind === "went"
        ? p.went
        : status.travelers.length > 0 && s.who.some((w) => !status.travelers.includes(w))
          ? p.checkedInBy(new Intl.ListFormat(undefined, { style: "long", type: "conjunction" }).format(status.travelers), when(status.at))
          : p.checkedIn(when(status.at));
  return (
    <p data-status={status.kind} className="mt-0.5 text-sm font-medium text-ink-2 tabular-nums">
      {text}
      {status.kind === "checkin" && status.note && <span className="block font-normal text-ink-2">{status.note}</span>}
    </p>
  );
}

/**
 * A stop's time, name and photo. The credit goes when the photo can't be shown. The title's bracketed note is the
 * travelers' (O-F34): the Worker never sends it to family, and a traveler viewing as family does not see it here either.
 */
function StopBody({ stop: s, state, status, name, photo }: { stop: PlanEvent; state: ThreadState; status: StopStatus; name: string; photo?: PhotoInfo }) {
  const photos = photo ? [photo] : [];
  const availability = usePhotoAvailability(photos);
  return (
    <>
      <div className="flex gap-3 sm:gap-4">
        <StopTime at={s.at} zone={s.zone} word={s.word} place={s.place} muted={state === "done"} until={s.until} />
        <div className="min-w-0 flex-1">
          <p className={clsx(status.kind === "skipped" ? "text-ink-3 line-through" : state === "done" ? "text-ink-2" : "text-ink")}>{name}</p>
          {s.places && s.places.length > 0 && <p className="text-sm text-ink-2">{s.places.join(" · ")}</p>}
          <StatusLine stop={s} status={status} />
        </div>
        {photo && (
          <div className="hidden shrink-0 sm:block">
            <OptionalPhotos photos={photos} availability={availability} photoClassName="aspect-[4/3] w-48 rounded-xl" />
          </div>
        )}
      </div>
      {photo && (
        <div className="sm:hidden">
          <OptionalPhotos photos={photos} availability={availability} className="pt-3" photoClassName="aspect-[16/10] w-full rounded-xl" />
        </div>
      )}
      <PhotoCredits photos={photos.filter((p) => !availability.gone.has(p.file))} className="mt-1.5" />
    </>
  );
}

/**
 * One day's stops on the thread. With `photoFor`, the stops that have a photo show it large. A stop is "done" only
 * when a traveler confirmed it (checked in, or marked it Went); the clock alone leaves it "Planned".
 */
export function DayThread({ stops, presence = NO_PRESENCE, photoFor, postsFor }: { stops: PlanEvent[]; presence?: FamilyPresence; photoFor?: (s: PlanEvent) => PhotoInfo | undefined; postsFor?: (s: PlanEvent) => JournalPost[] }) {
  // A place visited twice in a day: a link to it opens the first visit.
  const first = new Map<string, PlanEvent>();
  for (const s of stops) if (s.ref && !first.has(s.ref)) first.set(s.ref, s);
  return (
    <ol>
      {stops.map((s, i) => {
        const status = stopStatus(s, presence);
        const state: ThreadState = status.kind === "checkin" || status.kind === "went" ? "done" : "next";
        const { name } = splitStopTitle(s.title);
        const photo = photoFor?.(s);
        return (
          <ThreadItem key={`${s.at}-${s.title}`} id={s.ref && first.get(s.ref) === s ? stopAnchor(s.ref) : undefined} state={state} node={<StopDot state={state} />} last={i === stops.length - 1}>
            <StopBody stop={s} state={state} status={status} name={name} photo={photo} />
            {postsFor?.(s).map((p) => (
              <div key={p.id} className="mt-3">
                <JournalPostCard post={p} onItem={s.ref} />
              </div>
            ))}
          </ThreadItem>
        );
      })}
    </ol>
  );
}
