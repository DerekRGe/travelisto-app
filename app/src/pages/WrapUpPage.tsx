/**
 * The evening wrap-up (/wrap-up, travelers only, post-trip D2): one short screen for TODAY with three skippable
 * steps. What happened (Went / Skipped on each stop whose time has come), What did you pay (a Paid row per stop
 * with no cost recorded, then "Nothing else today" as an explicit answer), Photos.
 * It isn't a tab or a tile: Home's card (components/home/WrapUpCard.tsx) and the 18:00 notification lead here.
 * `?date=` finishes an earlier trip day ("Finish yesterday").
 */
import { cityName, useCities, useItemIndex } from "@/lib/items";
import { useContent } from "@/lib/content";
import { useMarkStop } from "@/components/itinerary/went";
import { DayPostmark } from "@/components/DayPostmark";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ArrowLeft, Check, Plus, SkipForward, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { passedStops, wrapUpName } from "@/components/home/wrap-up-stops";
import { useDayInPlace } from "@/components/itinerary/DayInPlace";
import { useDidntGo, useUndoDidntGo } from "@/components/itinerary/instead";
import { PhotoButton } from "@/components/journal/PhotoButton";
import { openSpendDialog } from "@/components/spend/PaidButton";
import { useTodayPaid } from "@/components/spend/TodayPaidPrompts";
import { openPayDialog } from "@/components/bookings/PayDueDialog";
import { fmtDue } from "@/lib/to-pay";
import { t } from "@/i18n";
import { useNow, useToday } from "@/lib/clock";
import { dayNumber, fmtDate, fmtDay } from "@/lib/dates";
import { tripMinutes } from "@/lib/now-next";
import { useStopMinutes } from "@/lib/stop-clock";
import { usePeople } from "@/lib/people";
import { itemTitle } from "@/lib/spend";
import { isTripDay, readSkipped, saveSkipped, useWrapUpDays, useWrapUpNeeds } from "@/lib/wrap-up";
import type { PlannedStop } from "@/shared/stop-edits";
import type { Day } from "@/shared/schema";

type Step = "stops" | "paid" | "photos";
type Stop = Day["stops"][number];

export default function WrapUpPage() {
  const people = usePeople();
  const clear = useSwitch("clear-pages");
  const today = useToday();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const asked = params.get("date");
  const date = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today ? asked : today;
  const needs = useWrapUpNeeds(date);
  const now = useNow(60_000);
  const minutesOf = useStopMinutes(date);
  const shown = passedStops(needs.markable, { date, today, minutes: tripMinutes(now), minutesOf });
  const toPay = useTodayPaid(date);
  const { set } = useWrapUpDays();
  const [skipped, setSkipped] = useState<string[]>(() => readSkipped(date));
  const w = t.notify.wrap;

  const skip = (step: Step, on: boolean) =>
    setSkipped((cur) => {
      const next = on ? [...new Set([...cur, step])] : cur.filter((s) => s !== step);
      saveSkipped(date, next);
      return next;
    });
  const complete: Record<Step, boolean> = {
    stops: shown.every((v) => v.outcome) || skipped.includes("stops"),
    // Only an explicit "Nothing else today" finishes it: a taxi or a snack is never in the plan.
    paid: skipped.includes("paid"),
    photos: needs.photos > 0 || skipped.includes("photos"),
  };
  const done = Object.values(complete).filter(Boolean).length;
  const all = done === 3;
  const home = t.shell.nav.home.label;
  // The stamp comes down once, when the last step is finished here; a day that was already wrapped up shows it in place.
  const [wasDone] = useState(all);

  // Wrapped up: remembered for this person and day, so Home stops offering it.
  useEffect(() => {
    if (all && needs.isTripDay && people.canWrite) set(date, "done");
  }, [all, needs.isTripDay, people.canWrite, date, set]);

  const back = (
    <Link to="/" className="mb-1 -ml-1 inline-flex min-h-11 items-center gap-1.5 px-1 text-sm text-ink-3 transition-colors hover:text-ink">
      <ArrowLeft size={16} aria-hidden /> {home}
    </Link>
  );

  if (!isTripDay(date))
    return (
      <div className="mx-auto max-w-xl">
        {back}
        <h1 className="font-display text-display font-medium text-ink">{w.title}</h1>
        <p className="mt-3 text-sm text-ink-2">{w.notTripDay}</p>
      </div>
    );

  if (all)
    return (
      <div className="mx-auto max-w-xl" data-testid="wrap-up-done">
        {back}
        {clear && <DayStamp date={date} went={needs.went} lands={!wasDone} />}
        <h1 className="font-display text-display font-medium text-ink">{w.allDone}</h1>
        <p className="mt-3 flex items-center gap-2 text-copy text-ink-2" role="status">
          <Check size={18} className="text-positive" aria-hidden /> {w.allDoneBody}
        </p>
        <Link to="/" className="btn btn-primary mt-6 min-h-11">
          {w.finishedBack}
        </Link>
      </div>
    );

  return (
    <div className="mx-auto grid max-w-xl gap-6">
      <header>
        {back}
        <h1 className="font-display text-display font-medium text-ink">{w.title}</h1>
        <p className="mt-1 text-sm text-ink-3">
          {fmtDay(date)} · <span role="status">{w.progress(done, 3)}</span>
        </p>
      </header>

      <Section id="stops" title={w.happened} hint={w.happenedHint} complete={complete.stops} skipped={skipped.includes("stops")} onSkip={(on) => skip("stops", on)}>
        {shown.length === 0 ? <p className="text-sm text-ink-3">{w.noStops}</p> : <ul className="divide-y divide-line rounded-xl border border-line bg-card">{shown.map((v) => <StopRow key={v.key} view={v} date={date} />)}</ul>}
      </Section>

      <Section id="paid" title={w.paid} hint={w.paidHint} complete={complete.paid} skipped={skipped.includes("paid")} onSkip={(on) => skip("paid", on)} skipLabel={w.nothingElse}>
        <ul className="divide-y divide-line rounded-xl border border-line bg-card">
          {toPay.map(({ item, due }) => (
            <li key={item.id} className="grid gap-2 px-4 py-3">
              <span className="text-copy text-ink [overflow-wrap:anywhere]">
                {wrapUpName(itemTitle(item)).name}
                {/* Still to pay on its booking: the expected amount, confirmed with Paid (lib/to-pay.ts). */}
                {due && <span className="block text-meta font-medium tabular-nums text-highlight">{t.money.toPay.expected(fmtDue(due.amount, due.currency))}</span>}
              </span>
              <span>
                <button type="button" className="btn btn-secondary min-h-11" onClick={() => (due ? openPayDialog(due.report.id) : openSpendDialog({ itemId: item.id, date }))} aria-label={w.paidFor(wrapUpName(itemTitle(item)).name)}>
                  {t.money.spend.quick.paid}
                </button>
              </span>
            </li>
          ))}
          <li className="px-4 py-2">
            <button type="button" className="btn btn-ghost min-h-11 -ml-2" onClick={() => openSpendDialog({ date })}>
              <Plus size={15} aria-hidden /> {w.otherCost}
            </button>
          </li>
        </ul>
      </Section>

      <Section id="photos" title={w.photos} hint={w.photosHint} complete={complete.photos} skipped={skipped.includes("photos")} onSkip={(on) => skip("photos", on)}>
        <ul className="divide-y divide-line rounded-xl border border-line bg-card">
          <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <span className="min-w-0 flex-1 text-sm text-ink-2">{needs.photos ? w.photoCount(needs.photos) : w.noPhotosYet}</span>
            <PhotoButton date={date} label={w.addDay} className="min-h-11" />
          </li>
          {needs.went
            .filter((v) => v.stop.ref)
            .map((v) => {
              const n = needs.photosFor(v.stop.ref!);
              const { name } = wrapUpName(v.stop.title);
              return (
                <li key={v.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block text-copy text-ink [overflow-wrap:anywhere]">{name}</span>
                    <span className="block text-meta text-ink-3">{n ? w.photoCount(n) : w.noPhotosYet}</span>
                  </span>
                  <PhotoButton date={date} itemId={v.stop.ref} label={w.addStop(name)} className="min-h-11" />
                </li>
              );
            })}
        </ul>
      </Section>

      <button
        type="button"
        className="btn btn-ghost min-h-11 justify-self-start"
        onClick={() => {
          set(date, "dismissed");
          navigate("/", { replace: true });
        }}
      >
        {w.skipTonight}
      </button>
    </div>
  );
}

/** The day's postmark over the line between the places we went to. */
function DayStamp({ date, went, lands }: { date: string; went: readonly PlannedStop<Stop>[]; lands: boolean }) {
  const { data } = useContent();
  const cities = useCities();
  const index = useItemIndex();
  const day = data?.days.find((d) => d.date === date);
  const place = day?.city && day.city !== "transit" ? cityName(cities, day.city).en : undefined;
  const points = went.flatMap((v) => {
    const at = v.stop.ref ? index.get(v.stop.ref) : undefined;
    return at?.lat != null && at.lng != null ? [{ lat: at.lat, lng: at.lng }] : [];
  });
  return (
    <div className="mt-2 mb-5">
      <DayPostmark day={t.common.dates.dayN(dayNumber(date))} place={place} date={fmtDate(date)} points={points} lands={lands} />
    </div>
  );
}

function Section({ id, title, hint, complete, skipped, onSkip, skipLabel, children }: { id: string; title: string; hint: string; complete: boolean; skipped: boolean; onSkip: (on: boolean) => void; skipLabel?: string; children: React.ReactNode }) {
  const w = t.notify.wrap;
  const clear = useSwitch("clear-pages");
  return (
    <section aria-labelledby={`wrap-${id}`} className="grid gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`wrap-${id}`} className="flex items-center gap-1.5 text-copy font-semibold text-ink">
            {title}
            {complete && <Check size={16} className="text-positive" aria-label={w.stepDone} />}
          </h2>
          {!clear && <p className="text-meta text-ink-3">{hint}</p>}
        </div>
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-2">
        {skipped ? (
          <>
            {skipLabel && (
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-2">
                <Check size={15} className="text-positive" aria-hidden /> {skipLabel}
              </span>
            )}
            <button type="button" className="btn btn-ghost min-h-11" onClick={() => onSkip(false)} aria-label={skipLabel ? w.undoFor(skipLabel) : undefined}>
              <Undo2 size={15} aria-hidden /> {w.undo}
            </button>
          </>
        ) : (
          !complete && (
            <button type="button" className={clsx("btn min-h-11", skipLabel ? "btn-secondary" : "btn-ghost")} onClick={() => onSkip(true)}>
              {skipLabel ?? w.skipStep}
            </button>
          )
        )}
      </div>
    </section>
  );
}

/** One stop: Went or Skipped in a tap (queued, with Undo), or what it was marked and Undo. */
function StopRow({ view: v, date }: { view: PlannedStop<Stop>; date: string }) {
  const inPlace = useDayInPlace();
  const [didntGo, question] = useDidntGo(date);
  const undoDidntGo = useUndoDidntGo();
  const people = usePeople();
  const w = t.notify.wrap;
  const { name, note } = wrapUpName(v.stop.title);
  const asView = { key: v.key, plan: v, stop: v.stop, name, outcome: v.outcome };
  const markStop = useMarkStop();
  // Taking a mark back also takes back the check-in Went made (./went.ts); marking here, at the end of the day, tells family nothing.
  const mark = (o: "done" | "skipped" | null) =>
    o === null ? markStop({ key: v.key, date }, null) :
    void people.setStopOutcome(v.key, o, { toast: o === "done" ? t.people.done.went : o === "skipped" ? t.people.done.skipped : t.people.done.undecided }).catch(() => {});
  const pill = "hit press inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold transition-colors duration-(--motion-fast)";
  return (
    <li className="grid gap-2 px-4 py-3">
      <span className="min-w-0">
        <span className="block text-copy text-ink [overflow-wrap:anywhere]">{name}</span>
        {(v.stop.time || note) && <span className="block text-meta text-ink-3 [overflow-wrap:anywhere]">{[v.stop.time, note].filter(Boolean).join(" · ")}</span>}
      </span>
      <span className="flex flex-wrap items-center gap-2">
      {v.outcome ? (
        <>
          <span className="text-sm text-ink-2">{v.outcome === "done" ? w.went : inPlace ? t.itinerary.inPlace.didntGo : w.skip}</span>
          <button type="button" onClick={() => (inPlace && v.outcome === "skipped" ? undoDidntGo(v.key) : mark(null))} aria-label={w.undoFor(name)} className={clsx(pill, "border-line bg-card text-ink-2 hover:text-ink")}>
            <Undo2 size={15} aria-hidden /> {w.undo}
          </button>
        </>
      ) : (
        <>
          <button type="button" onClick={() => mark("done")} aria-label={w.wentTo(name)} className={clsx(pill, "border-transparent bg-positive-soft text-positive hover:border-positive/40")}>
            <Check size={15} strokeWidth={2.5} aria-hidden /> {w.went}
          </button>
          <button type="button" onClick={() => (inPlace ? didntGo(asView) : mark("skipped"))} aria-label={inPlace ? t.itinerary.inPlace.didntGoTo(name) : w.skipName(name)} className={clsx(pill, "border-line bg-card text-ink-2 hover:border-line-strong hover:text-ink")}>
            <SkipForward size={15} aria-hidden /> {inPlace ? t.itinerary.inPlace.didntGo : w.skip}
          </button>
        </>
      )}
      </span>
      {question}
    </li>
  );
}
