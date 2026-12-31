/**
 * /prepare/tasks: every prep task, grouped by week (overdue first). Mine by default, Everyone one tap
 * away; topic chips filter (?topic=money); done tasks fold into one row at the bottom of each group.
 * Tasks marked "Not needed" fold into one section at the end, where they can be put back; "Add a task"
 * adds one in the app.
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import clsx from "clsx";
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import type { PrepTask, PrepTopic } from "@/shared/schema";
import { t } from "@/i18n";
import { Disclosure } from "@/components/Disclosure";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { PageHeader } from "@/components/PageHeader";
import { Skeleton } from "@/components/Skeleton";
import { Segmented } from "@/components/finance/Dash";
import { AddTaskButton } from "@/components/prepare/AddTask";
import { TaskRows } from "@/components/prepare/TaskRows";
import { topicLabel } from "@/components/prepare/topics";
import { usePrep, type Prep } from "@/components/prepare/usePrep";
import { fmtDate } from "@/lib/dates";
import { isFor, TOPICS, weekGroups, type WeekGroup } from "@/lib/prep";
import { Chip } from "@/components/ui/Chip";
import { usePhase } from "@/lib/phase";

type Who = "mine" | "everyone";

export default function PrepTasksPage() {
  const prep = usePrep();
  const over = usePhase().mode === "after";
  const [params, setParams] = useSearchParams();
  const who: Who = params.get("who") === "everyone" || !prep.me ? "everyone" : "mine";
  const topic = TOPICS.find((x) => x.id === params.get("topic"))?.id;
  const set = (k: string, v: string | undefined) =>
    setParams(
      (p) => {
        if (v) p.set(k, v);
        else p.delete(k);
        return p;
      },
      { replace: true },
    );
  const base = who === "mine" ? prep.myTasks : prep.tasks;
  const list = useMemo(() => base.filter((x) => !topic || x.topic === topic), [base, topic]);
  const groups = useMemo(() => weekGroups(list, prep.today), [list, prep.today]);
  const me = prep.me;
  const skipped = useMemo(() => prep.skipped.filter((x) => (!topic || x.topic === topic) && (who === "everyone" || !me || isFor(x, me))), [prep.skipped, topic, who, me]);
  const counts = useMemo(() => new Map(TOPICS.map((x) => [x.id, base.filter((y) => y.topic === x.id).length])), [base]);

  return (
    <>
      <PageHeader title={t.prepare.allTasks} lede={over ? t.prepare.tripOver : undefined} about={t.prepare.allTasksLede} actions={prep.loaded && !over && <AddTaskButton prep={prep} topic={topic} />} />
      {!prep.loaded && prep.status === "error" ? (
        <LoadError onRetry={prep.reload} />
      ) : !prep.loaded ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="grid gap-4">
          <div className="grid gap-2">
            {prep.me && (
              <Segmented<Who>
                label={t.prepare.allTasks}
                value={who}
                onChange={(v) => set("who", v === "everyone" ? v : undefined)}
                options={[
                  { id: "mine", label: `${t.prepare.mineTab} · ${prep.myTasks.filter((x) => !prep.isDone(x)).length}` },
                  { id: "everyone", label: t.prepare.everyoneTab },
                ]}
              />
            )}
            <TopicChips value={topic} onChange={(v) => set("topic", v)} counts={counts} />
          </div>
          {groups.length === 0 ? (
            <EmptyState compact title={t.prepare.noTasks} />
          ) : (
            <div className="card divide-y divide-line overflow-hidden">
              {groups.map((g) => (
                <Group key={g.key} group={g} prep={prep} everyone={who === "everyone"} showTopic={!topic} />
              ))}
            </div>
          )}
          {skipped.length > 0 && (
            <Disclosure title={t.prepare.notNeededFolded(skipped.length)}>
              <div className="card overflow-hidden">
                <TaskRows tasks={skipped} prep={prep} showTopic={!topic} everyone={who === "everyone"} />
              </div>
            </Disclosure>
          )}
        </div>
      )}
    </>
  );
}

function TopicChips({ value, onChange, counts }: { value?: PrepTopic; onChange: (v: string | undefined) => void; counts: Map<PrepTopic, number> }) {
  return (
    <div className="scroll-x -mx-1 flex gap-1.5 px-1 py-1" role="group" aria-label={t.prepare.topics}>
      <Chip pressed={!value} onClick={() => onChange(undefined)}>
        {t.prepare.allTopics}
      </Chip>
      {TOPICS.filter((x) => counts.get(x.id)).map((x) => (
        <Chip key={x.id} pressed={value === x.id} onClick={() => onChange(value === x.id ? undefined : x.id)}>
          {topicLabel(x.id)}
        </Chip>
      ))}
    </div>
  );
}

function groupLabel(g: WeekGroup, road: boolean): string {
  const w = t.prepare.group;
  if (g.kind === "overdue") return road ? t.prepare.beforeTrip : w.overdue;
  if (g.kind === "thisWeek") return w.thisWeek(fmtDate(g.date));
  if (g.kind === "week") return w.week(fmtDate(g.date));
  if (g.kind === "dayBefore") return w.dayBefore(fmtDate(g.date));
  if (g.kind === "arrival") return w.arrival;
  return w.anytime;
}

function Group({ group, prep, everyone, showTopic }: { group: WeekGroup; prep: Prep; everyone: boolean; showTopic: boolean }) {
  const road = useOnTheRoad();
  // On Everyone, a task is done once everyone it's for has done it.
  // Someone who marked it "Not needed" for themselves doesn't count.
  const finished = (x: PrepTask) => (everyone ? prep.travelers.filter((u) => prep.needs(x, u)).every((u) => prep.isDone(x, u)) : prep.isDone(x));
  const open = group.tasks.filter((x) => !finished(x));
  const done = group.tasks.filter(finished);
  return (
    <section aria-label={groupLabel(group, road)}>
      <div className={clsx("flex items-baseline justify-between gap-2 bg-sunken/60 px-4 py-2 text-xs font-semibold", group.kind === "overdue" && open.length && !road ? "text-accent" : "text-ink-2")}>
        <span>{groupLabel(group, road)}</span>
        <span className="font-normal text-ink-3 tabular-nums">{t.prepare.doneCountOf(done.length, group.tasks.length)}</span>
      </div>
      {open.length > 0 && <TaskRows tasks={open} prep={prep} showTopic={showTopic} everyone={everyone} />}
      {done.length > 0 && (
        <div className="px-4">
          <Disclosure title={t.prepare.doneFolded(done.length)}>
            <div className="-mx-4">
              <TaskRows tasks={done} prep={prep} showTopic={showTopic} everyone={everyone} />
            </div>
          </Disclosure>
        </div>
      )}
    </section>
  );
}
