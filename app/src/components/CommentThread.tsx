import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { ArrowUp, Trash2 } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { timeAgo } from "@/lib/dates";
import { useDraft } from "@/lib/drafts";
import { isImeComposing } from "@/lib/keys";
import { usePeople } from "@/lib/people";
import type { Comment } from "@/shared/api";
import { AutoTextarea } from "./AutoTextarea";
import { isAssistant } from "@/lib/assistant";
import { AssistantName } from "./AssistantName";
import { Avatar } from "./Avatar";
import { Translatable } from "./Translatable";

/**
 * Comments on any target id (item id, changeset id, day date…).
 *   <CommentThread targetId={item.id} />
 *   <CommentThread targetId={cs.id} alsoShow={cs.backlog_ids} />   // one thread per decision: older comments
 *                                                                  // stored on related ids show in it too
 * New comments go to `targetId`. Read-only when offline. Authors can delete their own comments.
 */
export function CommentThread({ targetId, alsoShow, className, autoFocus }: { targetId: string; alsoShow?: readonly string[]; className?: string; autoFocus?: boolean }) {
  const people = usePeople();
  const own = people.commentsFor(targetId);
  const comments = alsoShow?.length ? [...own, ...alsoShow.filter((id) => id !== targetId).flatMap((id) => people.commentsFor(id))].sort((a, b) => a.created_at.localeCompare(b.created_at)) : own;
  // Nothing said yet: the box to write in says so by itself.
  const clear = useSwitch("clear-pages");
  const canWrite = !people.readOnly;
  const fieldId = useId();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const draft = useDraft(`comment:${targetId}`, { body }, { dirty: !!body.trim() });
  const { load: loadDraft } = draft;

  useEffect(() => {
    setBody(loadDraft()?.body ?? "");
  }, [loadDraft]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    setBody("");
    try {
      await people.addComment(targetId, text);
      draft.clear();
    } catch {
      setBody(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={clsx("space-y-3", className)}>
      {comments.length === 0 && !(clear && canWrite) && <p className="text-sm text-ink-3">{t.collab.comments.none}</p>}
      <ul className="space-y-3">
        {comments.map((c) => (
          <li key={c.id} className={clsx("group flex gap-2.5", c.id.startsWith("tmp-") && "is-dimmed")}>
            <Avatar name={c.user} id={c.user_id} size={24} className="mt-0.5" decorative />
            <div className="min-w-0 flex-1">
              <div className="flex min-h-8 items-center gap-2 text-xs text-ink-3">
                {isAssistant(c.user_id ?? c.user) ? <AssistantName className="hit -my-1 py-1 font-semibold text-ink-2 underline decoration-line-strong underline-offset-2" /> : <span className="font-semibold text-ink-2">{c.user}</span>}
                <time dateTime={c.created_at}>{timeAgo(c.created_at)}</time>
                {people.isMe(c.user_id, c.user) && !c.id.startsWith("tmp-") && !people.readOnly &&
                  <DeleteComment comment={c} />}
              </div>
              <Translatable kind="comment" id={c.id} text={c.body}>
                {(text) => <p className="mt-0.5 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">{text}</p>}
              </Translatable>
            </div>
          </li>
        ))}
      </ul>
      {!people.readOnly && (
        <form onSubmit={submit} className="flex items-end gap-2">
          <label className="sr-only" htmlFor={fieldId}>
            {t.collab.comments.label}
          </label>
          <AutoTextarea
            wrapClassName="min-w-0 flex-1"
            id={fieldId}
            aria-required
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              if (!isImeComposing(e)) submit(e);
            }}
            rows={1}
            autoFocus={autoFocus}
            placeholder={t.collab.comments.placeholder}
            className="field min-h-11 py-2"
          />
          <button type="submit" disabled={busy || !body.trim()} className="btn btn-primary size-11 shrink-0 rounded-full p-0" aria-label={t.collab.comments.send} title={t.collab.comments.send} {...iconOnly("send")}>
            <ArrowUp size={18} />
          </button>
        </form>
      )}
    </div>
  );
}

/** Trash → Keep / Delete. A deleted comment can be put back (as a new comment, so it lands at the end). */
function DeleteComment({ comment }: { comment: Comment }) {
  const people = usePeople();
  const [confirm, setConfirm] = useState(false);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirm);
  if (!confirm)
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setConfirm(true)}
        className="hit ml-auto grid size-8 place-items-center rounded-full text-ink-3 transition-colors hover:bg-sunken hover:text-accent"
        aria-label={t.collab.comments.delete}
        title={t.collab.comments.delete}
        {...iconOnly("remove")}
      >
        <Trash2 size={14} aria-hidden />
      </button>
    );
  return (
    <span className="ml-auto flex items-center gap-1">
      <button ref={keepRef} type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)}>
        {t.collab.comments.keep}
      </button>
      <button
        type="button"
        className="btn btn-sm bg-accent text-on-accent"
        onClick={() => {
          land();
          setConfirm(false);
          // Undo: dropped from the phone's queue if it hasn't gone yet, else the comment is put back.
          people.deleteComment(comment.id, { toast: t.collab.comments.deleted }).catch(() => {});
        }}
      >
        {t.common.delete}
      </button>
    </span>
  );
}
