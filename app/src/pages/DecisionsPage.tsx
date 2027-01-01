/** /decisions: open questions (most urgent group first), the latest decisions, and one roadmap link. */
import clsx from "clsx";
import { ArrowRight, CalendarClock, ChevronDown, CircleAlert, Clock, MessageCircle, type LucideIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { CommentThread } from "@/components/CommentThread";
import { Disclosure } from "@/components/Disclosure";
import { DROP_IDEA_HREF } from "@/app/nav";
import { EmptyState } from "@/components/EmptyState";
import { RoleEmptyState } from "@/components/RoleEmptyState";
import { LoadError } from "@/components/LoadError";
import { PageHeader, SectionTitle } from "@/components/PageHeader";
import { SkeletonList } from "@/components/Skeleton";
import { parseDecisions, parseQuestions, type Decision, type Question, type QuestionGroup } from "@/components/prepare/parseDecisions";
import { useContent, usePage } from "@/lib/content";
import { useItemIndex } from "@/lib/items";
import { questionThread } from "@/lib/threads";
import { fmtDate, relDays } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { t } from "@/i18n";

// Keyed by the emoji that starts each heading in trip/open-questions.md. The heading's words say how urgent it is.
// The most urgent is ink with a strong edge and its mark: the action colour is only for things to act on (W-F29).
const URGENCY_LOOK: Record<string, { icon: LucideIcon; tone: string }> = {
  "🔴": { icon: CircleAlert, tone: "border-ink bg-card text-ink" },
  "🟡": { icon: Clock, tone: "border-highlight bg-highlight-soft text-highlight" },
  "🟢": { icon: CalendarClock, tone: "border-positive bg-positive-soft text-positive" },
};

const RECENT = 5;
const URGENCY = ["🔴", "🟡", "🟢"];

function GroupMark({ emoji }: { emoji: string }) {
  const Icon = URGENCY_LOOK[emoji]?.icon;
  if (Icon) return <Icon size={14} className="mr-1 inline align-[-2px]" aria-hidden />;
  return emoji ? <span aria-hidden className="mr-1">{emoji}</span> : null;
}

export default function DecisionsPage() {
  const log = usePage("decisions/log");
  const oq = usePage("decisions/open-questions");
  const decisions = useMemo(() => (log.page ? parseDecisions(log.page.html).sort((a, b) => b.date.localeCompare(a.date)) : []), [log.page]);
  const groups = useMemo(() => (oq.page ? parseQuestions(oq.page.html) : []), [oq.page]);
  const openCount = groups.reduce((a, g) => a + g.questions.length, 0);
  // The most urgent non-empty group opens; the rest wait behind a tap.
  const urgentId = useMemo(() => {
    const rank = (g: QuestionGroup) => (URGENCY.indexOf(g.emoji) + 1 || URGENCY.length + 1);
    return [...groups].filter((g) => g.questions.length).sort((a, b) => rank(a) - rank(b))[0]?.id;
  }, [groups]);
  const recent = decisions.slice(0, RECENT);
  const w = t.itinerary.decisions;
  const older = decisions.slice(RECENT);
  // Nothing asked and nothing settled: one empty page, not two panels that disagree (W-F15).
  const nothingAtAll = openCount === 0 && decisions.length === 0;

  return (
    <>
      <PageHeader
        word="decisions"
        title={t.shell.nav.decisions.label}
        about={w.lede}
        actions={
          nothingAtAll ? undefined : (
            <Link to="/decisions/roadmap" className="btn btn-secondary btn-sm">
              {w.roadmap} <ArrowRight size={14} />
            </Link>
          )
        }
      />
      {!log.pages && log.status === "error" ? (
        <LoadError onRetry={log.reload} />
      ) : !log.pages ? (
        <SkeletonList rows={3} rowClassName="h-24" />
      ) : nothingAtAll ? (
        <RoleEmptyState
          words={t.empty.decisions}
          step={(label) => (
            <Link to={DROP_IDEA_HREF} className="btn btn-secondary">
              {label}
            </Link>
          )}
        />
      ) : (
        <div className="space-y-10">
          <section aria-labelledby="oq">
            <SectionTitle id="oq" aside={w.openCount(openCount)}>
              {w.openQuestions}
            </SectionTitle>
            {groups.length === 0 ? (
              <EmptyState compact title={t.empty.noOpenQuestions} />
            ) : (
              <div className="space-y-3">
                {groups.map((g) =>
                  g.id === urgentId ? (
                    <div key={g.id}>
                      <div className="mb-2 flex items-center gap-2">
                        <span className={clsx("rounded-full border px-2.5 py-0.5 text-xs font-semibold", URGENCY_LOOK[g.emoji]?.tone ?? "border-line-strong bg-sunken text-ink-2")}>
                          <GroupMark emoji={g.emoji} />{g.title}
                        </span>
                        <span className="text-xs text-ink-3">{g.questions.length}</span>
                      </div>
                      <QuestionList questions={g.questions} />
                    </div>
                  ) : g.questions.length ? (
                    <Disclosure
                      key={g.id}
                      title={
                        <>
                          <GroupMark emoji={g.emoji} />{g.title}
                        </>
                      }
                      count={g.questions.length}
                    >
                      <QuestionList questions={g.questions} />
                    </Disclosure>
                  ) : null,
                )}
              </div>
            )}
          </section>

          <section aria-labelledby="log">
            <SectionTitle id="log" aside={decisions.length > RECENT ? w.latest(RECENT, decisions.length) : undefined}>
              {w.decided}
            </SectionTitle>
            {decisions.length === 0 ? (
              <EmptyState compact title={t.empty.noDecisionsYet} />
            ) : (
              <>
                <DecisionList items={recent} />
                {older.length > 0 && (
                  <Disclosure title={w.showAll(decisions.length)} className="mt-4">
                    <DecisionList items={older} prevDate={recent.at(-1)?.date} />
                  </Disclosure>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function QuestionList({ questions }: { questions: Question[] }) {
  return (
    <ul className="card divide-y divide-line">
      {questions.map((q) => (
        <QuestionRow key={q.id} q={q} />
      ))}
    </ul>
  );
}

function DecisionList({ items, prevDate }: { items: Decision[]; prevDate?: string }) {
  return (
    <ol className="relative ml-1.5 border-l border-line-strong pl-5 sm:pl-6">
      {items.map((d, i) => {
        const showDate = (i === 0 ? prevDate : items[i - 1].date) !== d.date;
        return (
          <li key={d.key} className="relative pb-6 last:pb-0">
            <span className="absolute top-1.5 -left-[1.6rem] size-2.5 rounded-full border-2 border-paper bg-ink-3 sm:-left-[1.85rem]" aria-hidden />
            {showDate && (
              <div className="mb-1 flex items-baseline gap-2">
                <time dateTime={d.date} className="text-sm font-semibold text-ink">
                  {fmtDate(d.date, true)}
                </time>
                <span className="text-xs text-ink-3">{relDays(d.date)}</span>
              </div>
            )}
            <Rich html={d.html} className="text-sm leading-relaxed text-ink-2 [&_strong]:text-ink" />
          </li>
        );
      })}
    </ol>
  );
}

/** Build-generated inline HTML with client-side navigation for internal links. */
function Rich({ html, className }: { html: string; className?: string }) {
  const navigate = useNavigate();
  return (
    <div
      className={clsx("rich [&_a]:underline [&_a]:decoration-line-strong [&_a]:underline-offset-2 [&_code]:rounded [&_code]:bg-sunken [&_code]:px-1 [&_code]:text-meta [&_p]:my-1 [overflow-wrap:anywhere]", className)}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        const href = a?.getAttribute("href");
        if (a && href?.startsWith("/") && !e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          navigate(href);
        }
      }}
    />
  );
}

function QuestionRow({ q }: { q: Question }) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const items = useItemIndex();
  const { data } = useContent();
  // One thread per decision: a question about a proposal or an item is discussed in its thread.
  const { targetId, alsoShow } = useMemo(() => questionThread(q, { items, changesets: new Set((data?.changesets ?? []).map((c) => c.id)) }), [q, items, data]);
  const n = [targetId, ...alsoShow].reduce((sum, id) => sum + people.commentsFor(id).length, 0);
  return (
    <li className="px-4 py-3">
      <Rich html={q.html} className="text-sm leading-relaxed text-ink [&_strong]:font-semibold" />
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="hit mt-1 inline-flex min-h-9 items-center gap-1.5 rounded-md text-xs font-medium text-ink-3 transition-colors hover:text-ink"
      >
        <MessageCircle size={14} />
        {n > 0 ? t.itinerary.decisions.comments(n) : t.itinerary.decisions.discuss}
        <ChevronDown size={14} className={clsx("transition-transform duration-(--motion-base)", open && "rotate-180")} />
      </button>
      {open && <CommentThread targetId={targetId} alsoShow={alsoShow} className="mt-2 border-l-2 border-line pl-3" autoFocus />}
    </li>
  );
}
