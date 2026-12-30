import clsx from "clsx";
import { AnimatePresence, m } from "motion/react";
import { useReducedMotion } from "@/lib/reduce-motion";
import { Check, Clock, MessageCircle, PencilLine, Undo2, WifiOff } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import type { Changeset } from "@/shared/schema";
import { withAssistantName } from "@/components/AssistantName";
import { Avatar } from "@/components/Avatar";
import { CommentThread } from "@/components/CommentThread";
import { Disclosure } from "@/components/Disclosure";
import { DocContent } from "@/components/DocContent";
import { Seal } from "@/components/StatusBadge";
import { fmtDate, timeAgo } from "@/lib/dates";
import { ASSISTANT_DISPLAY_NAME, assistantRuns, noAssistant } from "@/lib/assistant";
import { KIND_META, useItemIndex } from "@/lib/items";
import { useNow } from "@/lib/clock";
import { usePeople } from "@/lib/people";
import { withdrawApprovalWrite } from "@/lib/people-writes";
import { changesetState } from "@/lib/trip";
import { WAIT_DAYS, waitedOver } from "@/shared/waits";
import { closeWhen } from "./closeWhen";
import { ProposedBy } from "./ProposedBy";
import { typeMeta } from "./meta";

/** "Blair and Casey", "Casey", "Alex, Blair and Casey". */
export const listNames = (names: string[]) => t.common.list(names);

/** First paragraph of the proposal as plain text: the one-line summary. */
export function proposalSummary(html: string | undefined): string {
  if (!html) return "";
  let text = "";
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const p = [...doc.querySelectorAll("p, li")].find((el) => (el.textContent ?? "").trim().length > 0);
    text = (p?.textContent ?? "").trim();
  } else {
    text = html.replace(/<[^>]+>/g, " ").trim();
  }
  text = text.replace(/\s+/g, " ");
  return text.length > 220 ? `${text.slice(0, 220).replace(/\s+\S*$/, "")}…` : text;
}

/**
 * Overall outcome label for a proposal, in plain words, by the group's rules (src/shared/proposals.ts). Null for a
 * plain proposal that is still open: its rule sentence says everything ("If nobody asks for changes by …").
 */
export function proposalOutcome(cs: Changeset, st: ReturnType<typeof changesetState>, total: number) {
  const a = t.collab.approval;
  const r = st.rule;
  const positive = { tone: "var(--positive)", soft: "var(--positive-soft)" };
  // Neither is an action (the accent) nor a failure (The Problem Rule): a state that is neither is ink (DESIGN.md).
  const ink = { tone: "var(--ink)", soft: "var(--sunken)" };
  const highlight = { tone: "var(--highlight)", soft: "var(--highlight-soft)" };
  const grey = { tone: "var(--ink-3)", soft: "var(--sunken)" };
  if (st.picks) {
    if (st.agreed) return { label: r.why === "most-picks" ? a.decidedMost(st.agreed.title) : a.decidedAs(st.agreed.title), ...positive };
    if (st.split || r.tie) return { label: a.noAgreement, ...ink };
    return { label: a.votedOf(st.approved.length, total), ...highlight };
  }
  if (cs.accepted_on) return { label: a.inPlan, ...positive };
  if (r.ownerDecides && r.why === "owner-declined") return { label: t.collab.ownerReview.declinedBadge, ...grey };
  if (r.ownerDecides && !r.closed) return { label: t.collab.ownerReview.waitingBadge, ...highlight };
  if (r.passed) return { label: a.passedBadge, ...positive };
  if (r.state === "expired") return { label: a.closedBadge, ...grey };
  if (r.state === "blocked") return { label: a.changesRequested, ...ink };
  if (r.deferred) return { label: a.waitsForAnswersBadge, ...highlight };
  return null;
}

/** A plain proposal judged by the "majority" rule (not one that needs everyone, not a group decision). */
const isMajority = (r: { rule: string; needsAll: boolean }) => r.rule === "majority" && !r.needsAll;

/** How it closed, in one line. */
function closedText(st: ReturnType<typeof changesetState>, total: number) {
  const a = t.collab.approval;
  const r = st.rule;
  if (st.agreed) return r.why === "most-picks" ? a.decidedMost(st.agreed.title) : a.decidedAs(st.agreed.title);
  if (r.state === "expired") {
    if (r.why === "not-approved") return a.notApproved;
    if (isMajority(r)) return r.objections.length ? a.closedAsked(listNames(r.objections)) : a.closedNoMajority;
    return r.objections.length ? a.closedAsked(listNames(r.objections)) : a.closedDay;
  }
  if (r.state === "passed-by-all") return a.passedAll(total);
  return r.why === "majority" ? a.passedMajority(st.approved.length, total) : a.passedNobody;
}

/**
 * The rule in one plain sentence, first on the card (U2): "If nobody asks for changes by Fri 20 Nov, this goes into
 * the plan." (rule "no-objection"), or "If more of you approve than ask for changes …" (rule "majority"; no answers at all: it waits) A group decision: "Closes Fri 20 Nov — the option with the most picks wins." A proposal with no
 * deadline (published before the 48-hour rule) still needs everyone: "This goes into the plan once all three of you
 * approve." Then "On hold: …", a tie, or how it closed. The time comes from `closeWhen` (a clock time only inside the
 * last 24 hours; dated days as "the end of Fri 20 Nov (trip time)").
 */
export function RuleLine({ cs, st, now, total, byHand = false }: { cs: Changeset; st: ReturnType<typeof changesetState>; now: number; total: number; byHand?: boolean }) {
  const a = byHand ? { ...t.collab.approval, ...t.byHand.rule } : t.collab.approval;
  const r = st.rule;
  if (r.applied) return null; // "In the plan since …" says it
  const words = closeWhen(r.closesAt, now);
  if (r.closed) {
    return (
      <p className={clsx("rounded-lg px-3 py-2 text-sm", r.passed ? "bg-positive-soft text-positive" : "bg-sunken text-ink-2")} data-rule={r.state}>
        {r.passed && <Check size={14} className="mr-1 inline -translate-y-px" aria-hidden />}
        {closedText(st, total)}
      </p>
    );
  }
  let text: string;
  if (r.tie) text = a.tie(listNames(r.tie.map((id) => cs.options?.find((o) => o.id === id)?.title ?? id)));
  else if (r.deferred) text = a.waitsForAnswers;
  else if (r.state === "blocked") text = isMajority(r) ? a.notEnoughApprovals(listNames(r.objections)) : words ? a.onHoldDay(listNames(r.objections), words.by) : a.onHold(listNames(r.objections));
  else if (cs.options && r.ownerDecides) text = a.ownerPicks;
  else if (cs.options) text = words ? a.closesMost(words.at) : a.closesAll(total);
  else if (r.needsAll) text = words ? a.needsAllAt(total, words.by) : a.needsAll(total); // the rule "everyone", or published before the post-trip rule: all must approve
  else if (isMajority(r)) text = words ? a.ifMajority(words.by) : a.waitsForAnswers;
  else text = words ? a.ifNobody(words.by) : a.needsAll(total);
  return (
    <p className={clsx("flex items-start gap-2 text-copy leading-snug", words?.soon || r.state === "blocked" || r.tie ? "font-semibold text-ink" : "font-medium text-ink")} data-rule={r.state}>
      <Clock size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
      <span>{text}</span>
    </p>
  );
}

export function ApprovalCard({ cs }: { cs: Changeset }) {
  const people = usePeople();
  const idx = useItemIndex();
  const reduce = useReducedMotion();
  const uid = useId();
  const now = useNow(60_000);
  const st = changesetState(cs, people, now);
  const total = people.travelers.length;
  const finalized = !!cs.accepted_on;
  // Closed by the rules (or already in the plan): answers can't change any more.
  const closed = st.rule.closed;
  const [asking, setAsking] = useState(false);
  const { triggerRef: askRef } = useConfirmFocus(asking);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<false | "approve" | "changes" | "withdraw" | `choose:${string}`>(false);
  const [showComments, setShowComments] = useState(false);
  const [celebrate, setCelebrate] = useState(0);
  const prev = useRef(st.accepted);
  const summary = useMemo(() => proposalSummary(cs.html), [cs.html]);
  const a = t.collab.approval;

  // Celebrate only when the last approval lands while you're looking at the page.
  useEffect(() => {
    if (st.accepted && !prev.current) setCelebrate((n) => n + 1);
    prev.current = st.accepted;
  }, [st.accepted]);

  const backlog = people.state?.backlog ?? [];
  const linked = cs.backlog_ids.map((id) => ({ id, item: backlog.find((b) => b.id === id) }));
  const decisionFor = (name: string) => st.approvals.find((a) => a.user === name);
  const overall = proposalOutcome(cs, st, total);
  const changeNotes = st.approvals.filter((a) => a.decision === "changes" && a.note);
  // One thread per decision: the proposal's own, plus what was said on the ideas it came from.
  const threadIds = [cs.id, ...cs.backlog_ids];
  const commentCount = threadIds.reduce((n, id) => n + people.commentsFor(id).length, 0);

  const decide = async (decision: "approve" | "changes") => {
    if (decision === "changes" && !note.trim()) return;
    setBusy(decision);
    const me = people.me?.name;
    const left = people.travelers.filter((name) => name !== me && !st.approved.includes(name));
    // The success toast carries Undo (my previous answer back, or none).
    const message = decision === "approve" ? (left.length ? a.approvedWaiting(listNames(left)) : (noAssistant(people.state?.triage) ? t.byHand.approvals : a).approvedAll(total)) : a.noteSent;
    try {
      await people.approve(cs.id, decision, decision === "changes" ? note.trim() : undefined, undefined, { toast: message });
      setAsking(false);
      setNote("");
    } catch {
      /* friendly toast from usePeople */
    } finally {
      setBusy(false);
    }
  };

  const choose = async (optionId: string) => {
    if (!cs.options) return;
    setBusy(`choose:${optionId}`);
    const me = people.me?.name;
    const others = people.travelers.filter((name) => name !== me);
    const sameAsMe = others.filter((name) => st.picks?.get(optionId)?.includes(name));
    const notYet = others.filter((name) => !st.approved.includes(name));
    const title = cs.options.find((o) => o.id === optionId)?.title ?? "";
    const message = sameAsMe.length === others.length ? (noAssistant(people.state?.triage) ? t.byHand.approvals.pickedAll : assistantRuns(people.state?.triage) === "woken" ? a.pickedAll : a.pickedAllLater)(title) : notYet.length ? a.pickedWaiting(listNames(notYet)) : a.pickedSplit;
    try {
      await people.approve(cs.id, "choose", undefined, optionId, { toast: message });
    } catch {
      /* friendly toast from usePeople */
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    setBusy("withdraw");
    try {
      await people.write(withdrawApprovalWrite, { changeset_id: cs.id }, { toast: a.withdrawn });
    } catch {
      /* friendly toast from usePeople */
    } finally {
      setBusy(false);
    }
  };

  const noteHelpId = `${uid}-note-help`;

  return (
    <article
      id={cs.id}
      className={clsx("card relative flex scroll-mt-24 flex-col gap-4 overflow-hidden p-4 transition-[border-color,box-shadow] duration-500 sm:p-5", st.accepted ? "border-positive/50 shadow-float" : "shadow-card")}
    >
      <Celebration key={celebrate} run={celebrate > 0 && !reduce} />

      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-xl leading-snug font-medium text-ink">{cs.title}</h3>
          <div className="mt-1 text-sm text-ink-3" title={cs.id}>
            <ProposedBy by={cs.proposed_by} date={fmtDate(cs.date, true)} fallback={st.picks ? a.decision(fmtDate(cs.date, true)) : a.proposal(fmtDate(cs.date, true))} />
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5 pt-0.5">
          {overall &&
            (st.accepted ? (
              <Seal label={overall.label} size="sm" />
            ) : (
              <span className="rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap" style={{ color: overall.tone, background: overall.soft }}>
                {overall.label}
              </span>
            ))}
        </div>
      </header>

      <RuleLine cs={cs} st={st} now={now} total={total} byHand={noAssistant(people.state?.triage)} />
      {/* Passed and still not in the draft after days (roadmap O.10g): what it waits for, and what a trip owner can do by hand. */}
      {st.rule.passed && !st.rule.applied && waitedOver(st.rule.closedAt, WAIT_DAYS.passed, now) && (
        <p data-passed-waiting={cs.id} className="-mt-2 rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2">
          {noAssistant(people.state?.triage) ? t.byHand.waits.passed(WAIT_DAYS.passed) : withAssistantName(t.collab.waits.passed(ASSISTANT_DISPLAY_NAME, WAIT_DAYS.passed), true)}
        </p>
      )}
      {summary && <p className="-mt-1 text-copy leading-relaxed text-ink-2">{summary}</p>}

      {finalized && (
        <p className="rounded-lg bg-positive-soft px-3 py-2 text-sm text-positive">
          <Check size={14} className="mr-1 inline -translate-y-px" aria-hidden />
          {a.inPlanSince(fmtDate(cs.accepted_on, true))}
        </p>
      )}
      {st.split && !closed && !st.rule.tie && <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">{a.splitBody}</p>}

      {/* a group decision: the options are the vote */}
      {cs.options && st.picks && (
        <div className="grid gap-2">
          {!closed && <p className="text-sm text-ink-3">{st.rule.ownerDecides ? (people.me?.admin ? a.ownerPickOne : a.ownerPicksTheirs) : a.pickOne(total)}</p>}
          <ul className="grid gap-2">
            {cs.options.map((o) => {
              const who = st.picks!.get(o.id) ?? [];
              const isMine = st.mine?.choice === o.id;
              const won = st.agreed?.id === o.id;
              const locked = closed || people.readOnly || (st.rule.ownerDecides && !people.me?.admin);
              return (
                <li
                  key={o.id}
                  className={clsx(
                    "rounded-xl border p-3 transition-colors duration-(--motion-fast)",
                    won ? "border-positive bg-positive-soft" : isMine ? "border-ink-3" : "border-line",
                    st.accepted && !won && "is-dimmed",
                  )}
                >
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-ink">{o.title}</div>
                      {o.summary && <p className="mt-0.5 text-sm leading-relaxed text-ink-2">{o.summary}</p>}
                      <div className="mt-2 flex min-h-6 items-center gap-1.5">
                        {who.length ? (
                          who.map((name) => <Avatar key={name} name={name} size={24} />)
                        ) : (
                          <span className="text-xs text-ink-3">{a.noPicks}</span>
                        )}
                      </div>
                    </div>
                    {!locked ? (
                      <button
                        type="button"
                        disabled={!!busy || isMine}
                        aria-pressed={isMine}
                        onClick={() => choose(o.id)}
                        className={clsx("btn btn-sm shrink-0", isMine ? "btn-secondary text-positive" : "btn-primary")}
                      >
                        {isMine && <Check size={16} aria-hidden />} {isMine ? a.yourPick : busy === `choose:${o.id}` ? a.saving : a.choose}
                      </button>
                    ) : (
                      (won || isMine) && <Check size={18} className={won ? "text-positive" : "text-ink-3"} aria-label={won ? a.decidedAs(o.title) : a.yourPick} />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {st.mine && !closed && !people.readOnly && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-xs text-ink-3">{a.changeAnyTime}</span>
              <WithdrawButton busy={!!busy} onClick={withdraw} />
            </div>
          )}
          {people.readOnly && !closed && <span className="text-xs text-ink-3">{a.offline}</span>}
        </div>
      )}

      {/* who has answered: small avatars, each with a mark (✓ approved or chose, ✎ wants changes, · not yet) */}
      <div>
        <ul className="flex flex-wrap items-center gap-2" aria-label={a.votes}>
          {people.travelers.map((name) => {
            const d = decisionFor(name);
            const what = d?.decision === "choose" ? a.picked : d?.decision === "approve" ? a.approved : d?.decision === "changes" ? a.wantsChanges : a.waiting;
            return (
              <li key={name} className="relative" title={a.whoAnswered(name, what)}>
                <Avatar name={name} size={28} className={clsx(!d && "opacity-45 grayscale")} />
                <span className="sr-only">{a.whoAnswered(name, what)}</span>
                <m.span
                  key={d?.decision ?? "none"}
                  initial={reduce || !d ? false : { scale: 0.4, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: "spring", duration: 0.35, bounce: 0.4 }}
                  className={clsx(
                    "absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full text-xs leading-none font-bold ring-2 ring-card",
                    (d?.decision === "approve" || d?.decision === "choose") && "bg-positive text-on-accent",
                    d?.decision === "changes" && "bg-accent text-on-accent",
                    !d && "bg-sunken text-ink-3",
                  )}
                  aria-hidden
                >
                  {d?.decision === "approve" || d?.decision === "choose" ? "✓" : d?.decision === "changes" ? "✎" : "·"}
                </m.span>
              </li>
            );
          })}
        </ul>
        {changeNotes.length > 0 && (
          <ul className="mt-2.5 grid gap-1.5">
            {changeNotes.map((a) => (
              <li key={a.user} className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
                <span className="font-semibold text-ink">{a.user}:</span> {a.note}{" "}
                <time className="text-xs text-ink-3" dateTime={a.created_at}>
                  {timeAgo(a.created_at)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* my actions: the next step comes before the details */}
      {!closed &&
        !cs.options &&
        (people.readOnly ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line pt-3">
            <button type="button" disabled className="btn btn-secondary">
              <WifiOff size={16} aria-hidden /> {a.reconnect}
            </button>
            <span className="text-xs text-ink-3">{a.offline}</span>
          </div>
        ) : asking ? (
          <div className="grid gap-2 border-t border-line pt-3">
            <label className="label" htmlFor={`${uid}-note`}>
              {a.whatShouldChange}
            </label>
            <textarea
              id={`${uid}-note`}
              rows={3}
              autoFocus
              className="field py-2"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={a.notePlaceholder}
              aria-required
              aria-describedby={noteHelpId}
            />
            <p id={noteHelpId} className="text-xs text-ink-3">
              {note.trim() ? a.noteHelpFilled : a.noteHelpEmpty}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-ghost" onClick={() => setAsking(false)}>
                {t.common.cancel}
              </button>
              <button type="button" className="btn btn-primary" disabled={!!busy || !note.trim()} onClick={() => decide("changes")}>
                {busy === "changes" ? a.sending : a.sendRequest}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button
              type="button"
              disabled={!!busy || st.mine?.decision === "approve"}
              onClick={() => decide("approve")}
              className={clsx("btn", st.mine?.decision === "approve" ? "btn-secondary text-positive" : "btn-primary")}
            >
              <Check size={16} aria-hidden /> {st.mine?.decision === "approve" ? a.youApproved : busy === "approve" ? a.approving : a.approve}
            </button>
            <button ref={askRef} type="button" disabled={!!busy} onClick={() => setAsking(true)} className="btn btn-secondary">
              <PencilLine size={16} aria-hidden /> {st.mine?.decision === "changes" ? a.updateRequest : a.requestChanges}
            </button>
            {st.mine && <WithdrawButton busy={!!busy} onClick={withdraw} />}
          </div>
        ))}
      {closed && !finalized && st.mine && <p className="text-xs text-ink-3">{a.closed}</p>}

      {/* details, one tap away */}
      <div className="-my-1 divide-y divide-line border-y border-line">
        {cs.html && (
          <Disclosure title={a.readFull}>
            <DocContent html={cs.html} tasks={false} className="prose-sm pb-3" />
          </Disclosure>
        )}
        {cs.affects.length > 0 && (
          <Disclosure title={a.whatItTouches} count={cs.affects.length}>
            <ul className="flex flex-wrap gap-1.5 pb-3">
              {cs.affects.map((a) => {
                const it = idx.get(a);
                const route = a.startsWith("/");
                const to = route ? a : it?.href;
                const label = it?.name_en ?? (route ? routeLabel(a) : t.collab.approval.anItem);
                const chip = "inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full bg-sunken px-3 py-1 text-sm text-ink-2";
                return (
                  <li key={a} className="min-w-0">
                    {to ? (
                      <Link to={to} title={a} className={clsx(chip, "press hit hover:text-ink")}>
                        {it && <span className="size-1.5 shrink-0 rounded-full" style={{ background: KIND_META[it.kind].pin }} />}
                        <span className="truncate">{label}</span>
                      </Link>
                    ) : (
                      <span className={chip} title={a}>
                        <span className="truncate">{label}</span>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Disclosure>
        )}
        {linked.length > 0 && (
          <Disclosure title={a.fromIdeas} count={linked.length}>
            <ul className="grid gap-1.5 pb-3">
              {linked.map(({ id, item }) => {
                const TypeIcon = typeMeta(item?.type ?? "other").icon;
                return (
                  <li key={id}>
                    <Link to={`/backlog#${id}`} title={item?.title ?? id} className="press flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:border-line-strong">
                      <TypeIcon size={16} className="shrink-0 text-ink-3" aria-hidden />
                      <span className="line-clamp-2 min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{item?.title ?? a.anIdea}</span>
                      {item && <Avatar name={item.created_by} id={item.created_by_id} size={20} />}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Disclosure>
        )}
      </div>

      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setShowComments((v) => !v)}
          aria-expanded={showComments}
          className={clsx(
            "press hit inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-meta transition-colors duration-(--motion-fast)",
            showComments ? "border-ink-3 text-ink" : "border-line text-ink-3 hover:text-ink-2",
          )}
        >
          <MessageCircle size={14} aria-hidden />
          {commentCount > 0 && <span className="tabular-nums">{commentCount}</span>}
          <span>{a.discuss}</span>
        </button>
      </div>
      <AnimatePresence initial={false}>
        {showComments && (
          <m.div
            key="c"
            initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            animate={reduce ? { opacity: 1 } : { height: "auto", opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            className="overflow-hidden"
          >
            <CommentThread targetId={cs.id} alsoShow={cs.backlog_ids} />
          </m.div>
        )}
      </AnimatePresence>
    </article>
  );
}

/** Take my answer back (Undo in the toast puts it back). */
function WithdrawButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={busy} onClick={onClick} className="btn btn-ghost btn-sm min-h-11 text-ink-2">
      <Undo2 size={14} aria-hidden /> {t.collab.approval.withdraw}
    </button>
  );
}

/** "/itinerary/days/2026-11-11" -> "Itinerary › days › 2026-11-11" — readable without showing a raw path. */
export function routeLabel(route: string): string {
  const parts = route.split("/").filter(Boolean);
  if (!parts.length) return t.collab.approval.home;
  return parts.map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p).replace(/-/g, " ")).join(" › ");
}

/** A quiet burst of paper-lantern confetti + a soft positive wash when 3/3 lands. */
function Celebration({ run }: { run: boolean }) {
  if (!run) return null;
  const colors = ["var(--accent)", "var(--highlight)", "var(--positive)"];
  const bits = Array.from({ length: 18 }, (_, i) => {
    const angle = (i / 18) * Math.PI * 2 + (i % 2) * 0.2;
    const dist = 70 + ((i * 37) % 60);
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist - 20, r: (i * 53) % 180, c: colors[i % 3], s: 5 + (i % 3) * 2 };
  });
  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-hidden>
      <m.div className="absolute inset-0 bg-positive" initial={{ opacity: 0.18 }} animate={{ opacity: 0 }} transition={{ duration: 1.2, ease: "easeOut" }} />
      <div className="absolute top-10 right-12">
        {bits.map((b, i) => (
          <m.span
            key={i}
            className="absolute rounded-xs"
            style={{ width: b.s, height: b.s * 1.6, background: b.c }}
            initial={{ x: 0, y: 0, opacity: 1, rotate: 0, scale: 0.6 }}
            animate={{ x: b.x, y: b.y + 40, opacity: 0, rotate: b.r, scale: 1 }}
            transition={{ duration: 1.1, ease: [0.16, 1, 0.3, 1] }}
          />
        ))}
      </div>
    </div>
  );
}
