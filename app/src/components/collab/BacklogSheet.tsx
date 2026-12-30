import { ArrowRight, CalendarDays, ExternalLink, MapPin, MessageCircleQuestionMark, Stamp, Trash2 } from "lucide-react";
import { PreviewImage } from "./PreviewImage";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { toast } from "@/lib/toast";
import type { BacklogItem } from "@/shared/api";
import { AssistantName, withAssistantName } from "@/components/AssistantName";
import { Avatar } from "@/components/Avatar";
import { ASSISTANT_DISPLAY_NAME, assistantRuns, isAssistant, noAssistant } from "@/lib/assistant";
import { planLookup } from "@/lib/plan-people";
import { nameForToken } from "@/shared/plan/people";
import { CommentThread } from "@/components/CommentThread";
import { Dialog } from "@/components/Dialog";
import { IconTile } from "@/components/IconTile";
import { SheetStepper, useSheetKeys, type SheetNav } from "@/components/ItemSheet";
import { Translatable } from "@/components/Translatable";
import { useContent } from "@/lib/content";
import { fmtDate, timeAgo } from "@/lib/dates";
import { cityName, useCities, useItemIndex, usePlanLinks } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { AskEveryoneButton } from "./AskEveryoneButton";
import { questionAudience } from "@/shared/idea-questions";
import { FinishIdea } from "./FinishIdea";
import { BacklogStatus, useIdeaWaiting } from "./BacklogRow";
import { hostOf, typeMeta } from "./meta";
import { TikTokEmbed } from "./TikTokEmbed";

/**
 * The detail sheet for one idea: a bottom sheet on phones, a right-hand panel on laptops (so the
 * list stays in view), with ‹ › to step through the list. Top to bottom:
 *   1. type · status, who added it and when
 *   2. the question for the group, when triage asked one (the comments below are the answers)
 *   3. what happened to it: waiting for the trip owner / their computer, not this time, a note, the proposal
 *   4. city · day · the plan item it's about, then the text, the TikTok or the link
 *   5. what it added to the plan
 *   6. comments (always open), then Delete for the person who added it, while it's still new
 */
export function BacklogSheet({ item, open, onClose, nav }: { item: BacklogItem; open: boolean; onClose: () => void; nav?: SheetNav }) {
  const people = usePeople();
  const cities = useCities();
  const idx = useItemIndex();
  const results = usePlanLinks().get(item.id) ?? [];
  // The proposal it went into; no link when it isn't in the plan files (e.g. not published yet).
  const changesets = useContent().data?.changesets ?? [];
  const proposal = changesets.find((cs) => cs.id === item.changeset_id) ?? changesets.find((cs) => cs.backlog_ids.includes(item.id));
  const root = useRef<HTMLDivElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteFocus = useConfirmFocus(confirmDelete);
  const c = t.collab.card;
  const tx = t.collab.backlogPage;
  const tm = typeMeta(item.type);
  const asking = item.status === "question";
  // A time is promised only where a change wakes the assistant.
  const runs = assistantRuns(people.state?.triage);
  const woken = runs === "woken";
  const waiting = item.status === "needs-owner";
  const ideaWaiting = useIdeaWaiting(item);
  // A question for whoever added the idea (roadmap 5.20): they can answer it or ask everyone.
  const forSharer = questionAudience(item) === "sharer";
  const mineToAsk = forSharer && people.isMe(item.created_by_id, item.created_by);
  // Answers posted since triage asked: the next run picks them up.
  const answers = asking ? people.commentsFor(item.id).filter((x) => x.created_at > item.updated_at) : [];
  const city = item.city ? cityName(cities, item.city) : null;
  const about = item.target_id ? idx.get(item.target_id) : undefined;
  const canDelete = !people.readOnly && item.status === "new" && people.isMe(item.created_by_id, item.created_by);
  const isTikTok = item.type === "tiktok" && !!item.url;

  useSheetKeys(open, nav, root);
  // Stepping to another idea starts it at the top, with Delete unconfirmed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs per item, reads the DOM only
  useEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0 });
    setConfirmDelete(false);
  }, [item.id]);

  const note = (fallback: string) =>
    item.resolution_note ? <Translatable inline kind="backlog" id={item.id} field="resolution_note" text={item.resolution_note} /> : fallback;

  // Who wrote the note (roadmap 5.16): Robotita, or a person by their name now. A note older than the field, or by an id nobody knows, says nothing.
  const noteById = item.resolution_note ? item.resolution_note_by_id : null;
  const noteByAssistant = isAssistant(noteById);
  const noteByName = noteByAssistant ? ASSISTANT_DISPLAY_NAME : noteById ? nameForToken(noteById, planLookup(people.state?.people), "") : "";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      variant="side"
      toolbar={nav && <SheetStepper nav={nav} />}
      title={<Translatable inline kind="backlog" id={item.id} field="title" text={item.title} />}
    >
      <div ref={root} key={item.id} className="flex flex-col gap-4 pb-2">
        {/* 1. what it is, where it stands, who and when */}
        <div className="flex items-start gap-3">
          <IconTile icon={tm.icon} tone={tm.tone} />
          <div className="min-w-0 flex-1 text-sm">
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium text-ink-2">{tm.label}</span>
              <span aria-hidden className="text-ink-3">
                ·
              </span>
              <BacklogStatus item={item} />
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-3">
              <Avatar name={item.created_by} id={item.created_by_id} size={18} decorative />
              {isAssistant(item.created_by_id ?? item.created_by) ? <AssistantName /> : <span className="font-medium text-ink-2">{item.created_by}</span>}
              <span aria-hidden>·</span>
              <time dateTime={item.created_at}>{timeAgo(item.created_at)}</time>
            </p>
          </div>
        </div>

        {/* 2. the question, up front */}
        {asking && (
          <section aria-label={tx.questionTitle} className="rounded-xl border border-accent/30 bg-accent-soft px-3.5 py-3 [overflow-wrap:anywhere]">
            <h3 className="subhead flex items-center gap-1.5 text-accent">
              <MessageCircleQuestionMark size={14} aria-hidden /> {tx.questionTitle}
            </h3>
            <p className="mt-1 text-copy leading-snug font-medium text-ink">{note(c.tellMore)}</p>
            <p className="mt-1.5 text-xs text-ink-2">
              {answers.length
                ? (woken ? c.answeredBy : c.answeredByLater)(t.common.list([...new Set(answers.map((a) => a.user))]))
                : forSharer
                  ? mineToAsk
                    ? woken ? c.sharerAnswer : c.sharerAnswerLater
                    : c.sharerAsked(item.created_by)
                  : woken ? c.anyoneCanAnswer : c.anyoneCanAnswerLater}
              {runs === "scheduled" && ` ${(answers.length ? c.nextRun : c.nextRunAfterAnswer)(ASSISTANT_DISPLAY_NAME)}`}
            </p>
            <AskEveryoneButton item={item} className="mt-2" />
          </section>
        )}

        {/* 3. what happened to it */}
        {item.status === "declined" && (
          <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">
            <span className="font-medium text-ink">{c.notThisTime}</span>
            {note(c.noNote)}
          </p>
        )}
        {waiting && (
          <p className="rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
            <span className="font-medium text-ink">{c.waitingOwner}</span>
            {note(c.biggerChange)}
          </p>
        )}
        {ideaWaiting && (
          <p data-testid="idea-waiting" className="rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
            {noAssistant(people.state?.triage) ? t.byHand.waits.ideaBody : withAssistantName(t.collab.waits.ideaBody(ASSISTANT_DISPLAY_NAME), true)}
          </p>
        )}
        {item.status === "needs-local" && (
          <p className="rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2 [overflow-wrap:anywhere]">
            <span className="font-medium text-ink">{c.waitingComputer}</span>
            {note(woken ? c.tiktokBlocked : c.tiktokBlockedLater)}
          </p>
        )}
        {item.status !== "declined" && item.status !== "needs-local" && !waiting && !asking && item.resolution_note && (
          <p className="rounded-lg bg-positive-soft px-3 py-2 text-sm text-ink-2">{note("")}</p>
        )}
        {noteByName && (
          <p data-testid="note-author" className="-mt-2 flex items-center gap-1.5 px-1 text-xs text-ink-3">
            {!noteByAssistant && <Avatar name={noteByName} id={noteById ?? undefined} size={16} decorative />}
            <span>{withAssistantName(c.noteBy(noteByName), noteByAssistant)}</span>
          </p>
        )}
        <FinishIdea item={item} />
        {woken && (item.type === "tiktok" || item.type === "link") && (item.status === "new" || item.status === "triaging") && (
          <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-ink-2">{t.capture.videoWait}</p>
        )}
        {proposal && (
          <Link
            to={`/approvals#${proposal.id}`}
            className="press flex min-h-11 items-center gap-2.5 rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2 hover:text-ink"
          >
            <Stamp size={16} className="shrink-0 text-highlight" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-highlight">{proposal.accepted_on ? c.seeProposal : c.voteOnProposal}</span>
              <span className="line-clamp-2 block [overflow-wrap:anywhere]">{proposal.title}</span>
            </span>
            <ArrowRight size={16} className="shrink-0 text-highlight" aria-hidden />
          </Link>
        )}

        {/* 4. where, when, what it's about, then what they wrote */}
        {(city?.en || item.date || about || item.target_id) && (
          <div className="flex flex-wrap gap-1.5 text-xs text-ink-2">
            {city?.en && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2.5 py-1">
                <MapPin size={12} aria-hidden /> {city.en}
              </span>
            )}
            {item.date && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2.5 py-1">
                <CalendarDays size={12} aria-hidden /> {fmtDate(item.date)}
              </span>
            )}
            {about ? (
              <Link to={about.href} title={about.id} className="hit inline-flex max-w-full items-center gap-1 rounded-full bg-sunken px-2.5 py-1 hover:text-ink">
                <span className="text-ink-3">{c.about}</span> <span className="truncate font-medium" title={about.name_en}>{about.name_en}</span>
              </Link>
            ) : (
              item.target_id && (
                <span className="rounded-full bg-sunken px-2.5 py-1" title={item.target_id}>
                  {c.aboutSomething}
                </span>
              )
            )}
          </div>
        )}
        {item.body && (
          <Translatable kind="backlog" id={item.id} text={item.body}>
            {(text) => <p className="text-sm leading-relaxed whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]">{text}</p>}
          </Translatable>
        )}
        {isTikTok && <TikTokEmbed url={item.url!} title={item.title} />}
        {item.url && !isTikTok && (item.preview_title || item.preview_description) && (
          <div className="flex items-start gap-3 rounded-lg border border-line px-3 py-2 text-sm [overflow-wrap:anywhere]">
            <PreviewImage src={item.preview_image} className="size-20" />
            <div className="min-w-0 flex-1">
              {item.preview_site && <p className="text-xs text-ink-3">{item.preview_site}</p>}
              {item.preview_title && <p className="font-medium text-ink">{item.preview_title}</p>}
              {item.preview_description && <p className="mt-0.5 line-clamp-3 text-ink-2">{item.preview_description}</p>}
            </div>
          </div>
        )}
        {item.url && !isTikTok && (
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="hit inline-flex max-w-full items-center gap-1 self-start text-sm text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink"
          >
            <span className="truncate">{hostOf(item.url)}</span> <ExternalLink size={14} className="shrink-0" aria-hidden />
          </a>
        )}

        {/* 5. what it added to the plan */}
        {results.length > 0 && (
          <section aria-label={c.addedToPlan}>
            <h3 className="subhead mb-2">{c.addedToPlan}</h3>
            <ul className="flex flex-col gap-1.5">
              {results.map((r) => (
                <li key={r.key}>
                  <Link to={r.href} className="press hit flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:border-ink-3">
                    <span className="shrink-0 text-xs text-ink-3">{r.label}</span>
                    <span className="line-clamp-2 min-w-0 flex-1 font-medium text-ink [overflow-wrap:anywhere]" title={r.name}>{r.name}</span>
                    <ArrowRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* 6. the conversation */}
        <section aria-label={asking ? tx.yourAnswer : tx.comments} className="border-t border-line pt-3">
          <h3 className="subhead mb-1">{asking ? tx.yourAnswer : tx.comments}</h3>
          <CommentThread targetId={item.id} />
        </section>

        {canDelete && (
          <div className="flex justify-end">
            {confirmDelete ? (
              <span className="flex items-center gap-1">
                <button ref={deleteFocus.keepRef} type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>
                  {c.keep}
                </button>
                <button
                  type="button"
                  className="btn btn-sm bg-accent text-on-accent"
                  onClick={() =>
                    people
                      .deleteBacklog(item.id)
                      .then(() => {
                        // Re-adding gives it a new id, so only offer it when no votes or comments would be left behind.
                        const undoable = !people.commentsFor(item.id).length && !people.state?.votes.some((v) => v.target_id === item.id);
                        if (undoable) {
                          const { type, title, url, body, city, date, target_id } = item;
                          toast.success(tx.ideaDeleted, {
                            label: t.common.undo,
                            onClick: () => {
                              people.addBacklog({ type, title, url: url ?? undefined, body: body ?? undefined, city: city ?? undefined, date: date ?? undefined, target_id: target_id ?? undefined }).catch(() => {});
                            },
                          });
                        }
                        onClose();
                      })
                      .catch(() => setConfirmDelete(false))
                  }
                >
                  {t.common.delete}
                </button>
              </span>
            ) : (
              <button ref={deleteFocus.triggerRef} type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={14} aria-hidden /> {t.common.delete}
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
