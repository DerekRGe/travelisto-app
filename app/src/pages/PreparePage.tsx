/**
 * /prepare: what is left before the trip, then the topics (docs/prepare-redesign.md, roadmap D.8).
 *   1. "Before we go": every open task, booking and payment of mine, each with its date and one action (lib/before-trip.ts),
 *      then each person's progress in words (no rings, W-F25)
 *   2. Topic tiles in a fixed order, each with one status line (the same tiles as Explore and Trip)
 *   3. Save for offline, folded to one row until the week before we fly
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { CloudDownload, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { AddTaskButton } from "@/components/prepare/AddTask";
import { OfflineCard } from "@/components/prepare/OfflineCard";
import { BeforeTripList } from "@/components/BeforeTripList";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { SectionTitle } from "@/components/PageHeader";
import { onTheRoad, useBeforeTrip } from "@/lib/before-trip";
import { TOPIC_ICON, topicLabel } from "@/components/prepare/topics";
import { DEPARTURE, isTaskDone, usePrep, type Prep } from "@/components/prepare/usePrep";
import { daysBetween, fmtDate, fmtDay, timeAgo } from "@/lib/dates";
import { useHashAnchor } from "@/lib/hash-anchor";
import { lastSaved, offlineSupported } from "@/lib/offline";
import { isNewTip, isOpen, isSkipped, mine, PACKING_OPENS, TOPICS, topicStatus, type TopicStatus } from "@/lib/prep";
import { usePhase } from "@/lib/phase";
import type { PrepTask, PrepTopic } from "@/shared/schema";

/** The most pressing few; the rest open under them. */
const FIRST_LEFT = 5;

export default function PreparePage() {
  const prep = usePrep();
  useHashAnchor(prep.loaded);
  const left = daysBetween(prep.today, DEPARTURE);
  // After the trip Prepare is kept for next time: no countdown, nothing is late.
  const over = usePhase().mode === "after";
  const lede = over ? t.prepare.tripOver : left > 0 ? t.prepare.daysToGo(left) : left === 0 ? t.prepare.leaveToday : t.prepare.daysSince(-left);
  return (
    <>
      <PageHeader word="prepare" title={t.shell.nav.prepare.label} lede={lede} actions={prep.loaded && !over && <AddTaskButton prep={prep} />} />
      {!prep.loaded && prep.status === "error" ? (
        <LoadError onRetry={prep.reload} />
      ) : !prep.loaded ? (
        <div className="space-y-4" aria-busy role="status">
          <span className="sr-only">{t.common.loading}</span>
          <Skeleton className="h-52" />
          <Skeleton className="h-64" />
        </div>
      ) : prep.tasks.length === 0 && prep.guides.length === 0 ? (
        <EmptyState title={t.prepare.noGuides} body={t.prepare.noGuidesBody} />
      ) : (
        <div className="grid gap-8">
          {!over && <BeforeWeGo prep={prep} />}
          <Topics prep={prep} />
          <div id="save-offline" className="scroll-mt-20">
            <Offline today={prep.today} />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * "Before we go": the one list of what is left for me (roadmap D.8). Its lede counts it against the first day; with nothing
 * left, one sentence. Followers never see it (they have no tasks or bookings).
 */
function BeforeWeGo({ prep }: { prep: Prep }) {
  const { rows, ready } = useBeforeTrip();
  const p = t.prepare;
  const clear = useSwitch("clear-pages");
  const road = useOnTheRoad();
  if (!prep.people.isTraveler && prep.me) return null;
  // On the trip nothing counts down to leaving, and nothing is late: what can still be done, then what was left from before, closed.
  if (road && prep.me) {
    const { ahead, before } = onTheRoad(rows, DEPARTURE, prep.today);
    return (
      <>
        {ahead.length > 0 && (
          <section aria-labelledby="before-we-go" className="grid gap-3">
            <SectionTitle id="before-we-go">{p.stillLeft}</SectionTitle>
            <BeforeTripList rows={ahead} prep={prep} label={p.stillLeft} cap={FIRST_LEFT} unfold />
          </section>
        )}
        {before.length > 0 && (
          <Disclosure title={p.beforeTrip} count={before.length} variant="card">
            <BeforeTripList rows={before} prep={prep} label={p.beforeTrip} plain />
          </Disclosure>
        )}
      </>
    );
  }
  return (
    <section aria-labelledby="before-we-go" className="grid gap-3">
      <SectionTitle id="before-we-go" aside={rows.length > 0 ? p.leftBefore(rows.length, fmtDay(DEPARTURE)) : undefined}>
        {p.beforeGo}
      </SectionTitle>
      {!prep.me ? (
        <EmptyState compact title={p.signInTitle} body={p.signInBody} />
      ) : ready && rows.length === 0 ? (
        <RoleEmptyState compact words={t.empty.beforeGo} className="card" />
      ) : (
        <BeforeTripList rows={rows} prep={prep} label={p.beforeGo} cap={clear ? FIRST_LEFT : undefined} unfold={clear} />
      )}
      <Progress prep={prep} />
    </section>
  );
}

/** Each traveler's progress on the tasks open so far (theirs only), in words: "You: 0 of 8 done · Blair: 2 of 7 done". No rings (W-F25). */
function Progress({ prep }: { prep: Prep }) {
  const { allTasks, travelers, isDone, today, me, needs } = prep;
  const rows = travelers.map((name) => {
    // Theirs, less what's "Not needed" for them.
    const open = mine(allTasks, name).filter((x) => isOpen(x, today) && needs(x, name));
    const n = open.filter((x) => isDone(x, name)).length;
    return { name, n, total: open.length };
  });
  if (!rows.some((r) => r.total)) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-sm text-ink-2" aria-label={t.prepare.progress}>
      {rows
        .filter((r) => r.total > 0)
        .map(({ name, n, total }) => (
          <li key={name} className={clsx("tabular-nums", name === me && "font-medium text-ink")}>
            {t.prepare.doneOf(name === me ? t.common.you : name, n, total)}
          </li>
        ))}
    </ul>
  );
}

const TONE: Record<TopicStatus["tone"], string> = { late: "font-semibold text-ink", now: "text-highlight", wait: "text-ink-3", ok: "text-positive", none: "text-ink-3" };

function statusText(s: TopicStatus, road = false): string | undefined {
  if (s.tone === "late" && road) return t.prepare.tile.toDo(s.count!);
  if (s.tone === "late") return t.prepare.tile.overdue(s.count!);
  if (s.tone === "now") return t.prepare.tile.toDo(s.count!);
  if (s.tone === "wait") return t.prepare.tile.opens(fmtDate(s.date));
  if (s.tone === "ok") return t.prepare.tile.done;
  return undefined;
}

function Topics({ prep }: { prep: Prep }) {
  const { myTasks, isDone, today, tips, guides, people, me } = prep;
  const packingPage = guides.find((g) => g.topic === "packing");
  // A task that names plan items is those items' booking rows in "Before we go" (lib/before-trip.ts): its tile counts them
  // as "to book", the same rows, never as tasks "to do".
  const all = useBeforeTrip().rows;
  const road = useOnTheRoad();
  // On the trip only what can still be booked counts, as in the list above and on Bookings.
  const rows = road ? onTheRoad(all, DEPARTURE, today).ahead : all;
  const gone = road ? new Set(all.filter((r) => r.kind === "booking" && !rows.includes(r)).map((r) => r.id)) : undefined;
  const bookings = new Map(rows.filter((r) => r.kind === "booking").map((r) => [r.id, r]));
  const namesBooking = (x: PrepTask) => (x.items ?? []).some((id) => bookings.has(id) || gone?.has(id));
  const tiles = TOPICS.map((topic) => {
    const guide = guides.find((g) => g.topic === topic.id);
    const own = myTasks.filter((x) => x.topic === topic.id);
    let status = topicStatus(
      own.filter((x) => !namesBooking(x)),
      (x) => isDone(x),
      today,
    );
    let text = statusText(status, road);
    if (road && status.tone === "late") status = { ...status, tone: "now" };
    const toBook = [...new Set(own.filter((x) => !isDone(x) && isOpen(x, today)).flatMap((x) => (x.items ?? []).filter((id) => bookings.has(id))))];
    if (toBook.length) {
      const late = !road && toBook.some((id) => (bookings.get(id)?.late ?? 0) > 0);
      text = [status.tone === "late" || status.tone === "now" ? text : undefined, t.prepare.tile.toBook(toBook.length)].filter(Boolean).join(" · ");
      if (status.tone !== "late") status = late ? { tone: "late", count: toBook.length } : { tone: "now", count: toBook.length };
    }
    // The packing list's own tick boxes count from the week before we fly.
    if (topic.id === "packing" && packingPage && status.tone !== "late" && status.tone !== "now") {
      const left = me ? packingPage.tasks.filter((x) => !isTaskDone(people, x.id, x.done, me) && !isSkipped({ id: x.id, aliases: [] }, people.prepOverrides, me)).length : 0;
      if (today < PACKING_OPENS) {
        status = { tone: "wait", date: PACKING_OPENS };
        text = statusText(status);
      } else if (left) {
        status = { tone: "now", count: left };
        text = t.prepare.tile.toPack(left);
      }
    }
    if (status.tone === "none") {
      const n = tips.filter((x) => x.topic === topic.id).length;
      text = n ? t.prepare.tile.tips(n) : undefined;
    }
    const to = guide ? `/${guide.slug}` : `/prepare/tasks?topic=${topic.id}`;
    return { id: topic.id, to, status, text };
  });
  const fresh = tips.filter((x) => isNewTip(x, today)).length;
  return (
    // Two or three tiles a row, one where the row is narrow for its text size (under 20rem: large text, roadmap D.18).
    <section aria-labelledby="topics" className="@container">
      <h2 id="topics" className="mb-3 font-display text-xl font-medium text-ink">
        {t.prepare.topics}
      </h2>
      <ul className="stagger grid grid-cols-2 gap-2.5 sm:grid-cols-3 @max-[20rem]:grid-cols-1!">
        {tiles.map((tile, i) => (
          <Tile key={tile.id} i={i} to={tile.to} topic={tile.id} label={topicLabel(tile.id)} text={tile.text} tone={TONE[tile.status.tone]} />
        ))}
        <Tile i={tiles.length} to="/prepare/tips" label={fresh ? t.prepare.newTips : t.prepare.tipsTitle} text={fresh ? t.prepare.tile.newCount(fresh) : t.prepare.tile.tips(tips.length)} tone={fresh ? "font-semibold text-accent" : "text-ink-3"} />
      </ul>
    </section>
  );
}

function Tile({ i, to, topic, label, text, tone }: { i: number; to: string; topic?: PrepTopic; label: string; text?: string; tone: string }) {
  const Icon = topic ? TOPIC_ICON[topic] : Sparkles;
  return (
    <li style={{ ["--i" as string]: i } as React.CSSProperties}>
      <Link to={to} className="press card flex h-full min-h-16 items-center gap-3 px-3 py-2.5 transition-[border-color] hover:border-line-strong">
        <span className="grid size-[36px] shrink-0 place-items-center rounded-lg bg-accent-soft text-accent" aria-hidden>
          <Icon size={18} />
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className="text-copy leading-tight font-semibold">{label}</span>
          {text && <span className={clsx("text-xs leading-snug tabular-nums", tone)}>{text}</span>}
        </span>
      </Link>
    </li>
  );
}

/** One quiet row until the week before we fly; then a full card if this phone hasn't saved yet. */
function Offline({ today }: { today: string }) {
  if (!offlineSupported()) return null;
  const saved = lastSaved();
  if (!saved && today >= PACKING_OPENS) return <OfflineCard />;
  return (
    <Disclosure
      variant="card"
      title={
        <span className="flex items-center gap-2.5">
          <CloudDownload size={18} className="shrink-0 text-accent" aria-hidden />
          <span className="min-w-0">
            <span className="block text-copy font-semibold text-ink">{t.prepare.offline.label}</span>
            <span className="block text-xs font-normal text-ink-3">{saved ? t.prepare.offline.saved(timeAgo(saved.at)) : t.prepare.offline.notSaved}</span>
          </span>
        </span>
      }
    >
      <OfflineCard bare />
    </Disclosure>
  );
}
