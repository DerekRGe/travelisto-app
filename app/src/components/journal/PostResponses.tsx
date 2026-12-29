/**
 * Reactions and short replies under a journal post (post-trip F1). Family and travelers can both respond; the
 * travelers see who did, so whoever wrote it knows it's being read. Plain text only, up to 500 characters.
 */
import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { Chip } from "@/components/ui/Chip";
import { lang as currentLang, t } from "@/i18n";
import { timeAgo } from "@/lib/dates";
import { deleteReply, sendReply, toggleReaction } from "@/lib/journal-social";
import { usePeople } from "@/lib/people";
import { viewingAsFamily } from "@/lib/view-as";
import { JOURNAL_REACTION_KEYS, JOURNAL_REACTIONS, JOURNAL_REPLY_MAX, type JournalPost, type JournalReply } from "@/shared/api";
import { TranslatedToggle, useJournalText } from "./JournalText";
import { tripReadOnly } from "@/shared/api";
import { iconOnly } from "@/components/ui/iconOnly";

/** Whoever is signed in may respond: family and travelers, never a preview or "View as family". */
export function useCanRespond() {
  const { viewer } = usePeople();
  return viewer && !tripReadOnly(viewer) && !viewingAsFamily() ? viewer : null;
}

export function JournalReactions({ post }: { post: JournalPost }) {
  const me = useCanRespond();
  const j = t.journal;
  const given = post.reactions ?? [];
  // Others see only the reactions someone gave; whoever can react sees the whole small set.
  const keys = me ? JOURNAL_REACTION_KEYS : JOURNAL_REACTION_KEYS.filter((k) => given.some((r) => r.key === k));
  if (!keys.length) return null;
  return (
    <div role="group" aria-label={j.reactionsLabel} className="flex flex-wrap gap-1.5">
      {keys.map((key) => {
        const r = given.find((x) => x.key === key);
        const label = j.react(j.reactionNames[key], r?.by.join(", ") ?? "");
        return (
          <Chip
            key={key}
            pressed={!!r?.mine}
            count={r?.by.length || undefined}
            aria-label={label}
            title={label}
            disabled={!me}
            className="min-w-11 justify-center px-2.5 disabled:opacity-100"
            onClick={() => me && void toggleReaction(post, key, me.name)}
          >
            <span aria-hidden>{JOURNAL_REACTIONS[key]}</span>
          </Chip>
        );
      })}
    </div>
  );
}

function ReplyLine({ post, reply }: { post: JournalPost; reply: JournalReply }) {
  const shown = useJournalText(reply.body, reply.lang, reply.translated);
  const [asking, setAsking] = useState(false);
  const j = t.journal;
  return (
    <li className="flex gap-2.5">
      <Avatar name={reply.author} size={24} decorative />
      <div className="min-w-0 flex-1 text-sm">
        <p>
          <span className="font-semibold text-ink">{reply.author}</span> <span className="text-xs text-ink-3">{timeAgo(reply.created_at)}</span>
        </p>
        <p lang={shown.translated ? shown.reader : (shown.from ?? undefined)} className="whitespace-pre-wrap text-ink-2">
          {shown.text}
        </p>
        <TranslatedToggle available={shown.available} translated={shown.translated} setOriginal={shown.setOriginal} />
        {asking && (
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsking(false)}>
              {t.common.cancel}
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void deleteReply(post, reply)}>
              {j.deleteReply}
            </button>
          </p>
        )}
      </div>
      {reply.removable && !asking && (
        <button type="button" className="btn btn-ghost hit -my-1 size-9 shrink-0 p-0" aria-label={j.deleteReply} title={j.deleteReply} {...iconOnly("remove")} onClick={() => setAsking(true)}>
          <Trash2 size={14} aria-hidden />
        </button>
      )}
    </li>
  );
}

/** The replies so far, and the reply box once `open` (the card's "Reply" button). */
export function JournalReplies({ post, open = false, onClose }: { post: JournalPost; open?: boolean; onClose?: () => void }) {
  const me = useCanRespond();
  const { isFamily } = usePeople();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const j = t.journal;
  const replies = post.replies ?? [];
  if (!replies.length && !(me && open)) return null;
  const left = JOURNAL_REPLY_MAX - text.length;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!me || !body || busy) return;
    setBusy(true);
    setText("");
    const ok = await sendReply(post, body, me.name, { lang: currentLang(), family: isFamily });
    if (!ok) setText(body);
    setBusy(false);
    if (ok) onClose?.();
  };
  return (
    <div className="space-y-2.5">
      {replies.length > 0 && (
        <ul aria-label={j.replies} className="space-y-2.5">
          {replies.map((r) => (
            <ReplyLine key={r.id} post={post} reply={r} />
          ))}
        </ul>
      )}
      {me && open && (
        <form onSubmit={submit} className="flex items-end gap-2">
          <label htmlFor={id} className="sr-only">
            {j.replyLabel}
          </label>
          <textarea
            id={id}
            rows={1}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Escape" && !text) onClose?.();
            }}
            className="field min-h-11 flex-1 resize-none text-sm"
            maxLength={JOURNAL_REPLY_MAX}
            placeholder={j.replyPlaceholder}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby={left < 60 ? `${id}-left` : undefined}
          />
          <button type="submit" className="btn btn-secondary btn-sm hit" disabled={!text.trim() || busy}>
            {j.send}
          </button>
          {left < 60 && (
            <span id={`${id}-left`} className="sr-only" aria-live="polite">
              {j.charsLeft(left)}
            </span>
          )}
        </form>
      )}
    </div>
  );
}
