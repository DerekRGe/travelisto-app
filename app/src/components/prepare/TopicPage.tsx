/**
 * A Prepare guide as a topic page (docs/prepare-redesign.md). Same shape for every topic:
 *   1. In 30 seconds (front matter `tldr`)
 *   2. Your tasks in this topic (done ones folded)
 *   3. The trip's documents with this topic (roadmap F.7), each opening in the reader
 *   4. Tips, then "If something goes wrong" and "Show this" (data/prep-tips.csv)
 *   5. The full guide, each section folded
 */
import { Back } from "@/components/Back";
import { useEffect, useMemo } from "react";
import type { Page } from "@/shared/schema";
import { t } from "@/i18n";
import { Disclosure } from "@/components/Disclosure";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { byDue, byTip, isOpen } from "@/lib/prep";
import { AddTaskButton } from "./AddTask";
import { GuideSections } from "./GuideSections";
import { TaskRows } from "./TaskRows";
import { TopicDocuments } from "./TopicDocuments";
import { FixCards, PhraseCards, TipCards } from "./Tips";
import { topicLabel } from "./topics";
import { usePrep } from "./usePrep";
import { tripSettings } from "@/shared/trip-settings";

/** A one-line task row (TaskRows): 12px padding, a title line and a meta line. */
const TASK_ROW_PX = 62;

export function TopicPage({ page }: { page: Page }) {
  const prep = usePrep();
  const topic = page.topic!;
  const { myTasks, tips, today, isDone, people } = prep;
  const tasks = useMemo(() => myTasks.filter((x) => x.topic === topic).sort(byDue), [myTasks, topic]);
  const open = tasks.filter((x) => !isDone(x) && isOpen(x, today));
  const later = tasks.filter((x) => !isDone(x) && !isOpen(x, today));
  const done = tasks.filter((x) => isDone(x));
  const mineTips = tips.filter((x) => x.topic === topic).sort(byTip);
  const cards = mineTips.filter((x) => x.kind !== "fix" && x.kind !== "phrase");
  const fixes = mineTips.filter((x) => x.kind === "fix");
  const phrases = mineTips.filter((x) => x.kind === "phrase");
  // "Your tasks" needs to know who I am, which waits for the server; hold its space so what's below doesn't jump.
  const heldRows = people.connection === "loading" && tasks.length === 0 ? prep.tasks.filter((x) => x.topic === topic && isOpen(x, today)).length : 0;
  useEffect(() => {
    document.title = `${page.title} · ${tripSettings().shortName}`;
    return () => {
      document.title = tripSettings().shortName;
    };
  }, [page.title]);

  // Packing is a list to tick off, so it is the page: open, titled for what it is, straight after the summary (W-F14).
  const packing = topic === "packing";
  const guide = (
    <section aria-labelledby="guide">
      <SectionTitle id="guide">{packing ? t.prepare.packingList : t.prepare.fullGuide}</SectionTitle>
      <GuideSections html={page.html} topic={topic} openAll={packing} />
    </section>
  );

  return (
    // Prepare's own column width (W-F30): opening a topic no longer narrows the page.
    <article className="grid min-w-0 gap-8">
      <div>
        <Back inPage />
        <PageHeader title={page.title || topicLabel(topic)} />
        {page.tldr && page.tldr.length > 0 && (
          <section className="card px-4 py-3.5" aria-labelledby="tldr">
            <h2 id="tldr" className="mb-2 font-display text-lg font-medium text-ink">
              {t.prepare.tldr}
            </h2>
            <ul className="grid list-disc gap-1.5 pl-5 text-copy leading-snug text-ink marker:text-accent">
              {page.tldr.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {packing && guide}

      {heldRows > 0 && (
        <section aria-hidden>
          <SectionTitle>{t.prepare.yourTasks}</SectionTitle>
          <div className="skeleton" style={{ height: heldRows * TASK_ROW_PX }} />
        </section>
      )}

      {(tasks.length > 0 || (prep.loaded && !!prep.me)) && (
        <section aria-labelledby="tasks">
          <SectionTitle id="tasks" aside={tasks.length > 0 ? t.prepare.doneCountOf(done.length, tasks.length) : undefined}>
            {t.prepare.yourTasks}
          </SectionTitle>
          {open.length > 0 && (
            <div className="card overflow-hidden">
              <TaskRows tasks={open} prep={prep} />
            </div>
          )}
          {later.length > 0 && (
            <Disclosure title={t.prepare.laterFolded(later.length)} className="mt-1">
              <div className="card overflow-hidden">
                <TaskRows tasks={later} prep={prep} />
              </div>
            </Disclosure>
          )}
          {done.length > 0 && (
            <Disclosure title={t.prepare.doneFolded(done.length)}>
              <div className="card overflow-hidden">
                <TaskRows tasks={done} prep={prep} />
              </div>
            </Disclosure>
          )}
          <AddTaskButton prep={prep} topic={topic} className="mt-2" />
        </section>
      )}

      <TopicDocuments topic={topic} />

      {cards.length > 0 && (
        <section aria-labelledby="tips">
          <SectionTitle id="tips" aside={String(cards.length)}>
            {t.prepare.tips}
          </SectionTitle>
          <TipCards tips={cards} today={today} />
        </section>
      )}

      {fixes.length > 0 && (
        <section aria-label={t.prepare.kind.fix}>
          <FixCards tips={fixes} />
        </section>
      )}

      {phrases.length > 0 && (
        <section aria-labelledby="phrases">
          <SectionTitle id="phrases">{t.prepare.showThis}</SectionTitle>
          <PhraseCards tips={phrases} />
        </section>
      )}

      {!packing && guide}
    </article>
  );
}
