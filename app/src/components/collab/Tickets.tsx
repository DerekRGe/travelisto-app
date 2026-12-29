import { FileText, Image as ImageIcon, Loader2, Paperclip, Ticket, X } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { fileUrl, usePeople } from "@/lib/people";
import { iconOnly } from "@/components/ui/iconOnly";
import { toast } from "@/lib/toast";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, type Attachment } from "@/shared/api";

const kb = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const iconFor = (type: string) => (type === "application/pdf" ? FileText : type.startsWith("image/") ? ImageIcon : Ticket);

/** One file as a tappable row: opens the ticket in a new tab (offline only if this phone chose to keep tickets). */
export function FileRow({ a, canRemove }: { a: Attachment; canRemove?: boolean }) {
  const people = usePeople();
  const Icon = iconFor(a.content_type);
  const [confirm, setConfirm] = useState(false);
  const { triggerRef, keepRef, land } = useConfirmFocus(confirm);
  return (
    <li className="flex items-center gap-2">
      <a href={fileUrl(a.id)} target="_blank" rel="noreferrer" className="press hit flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg bg-sunken px-3 py-2 text-sm text-ink hover:bg-line">
        <Icon size={16} className="shrink-0 text-accent" aria-hidden />
        <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={a.filename}>{a.filename}</span>
        <span className="shrink-0 text-xs text-ink-3">{kb(a.size)}</span>
      </a>
      {canRemove && (
        confirm ? (
          <span className="flex shrink-0 items-center gap-1">
            <button ref={keepRef} type="button" onClick={() => setConfirm(false)} className="btn btn-ghost btn-sm">{t.collab.tickets.keep}</button>
            <button type="button" onClick={() => { land(); people.deleteFile(a.id).catch(() => {}); }} disabled={people.readOnly || !people.online} className="btn btn-ghost btn-sm text-accent">{t.common.remove}</button>
          </span>
        ) : (
          <button
            ref={triggerRef}
            type="button"
            aria-label={t.collab.tickets.removeFile(a.filename)}
            title={t.collab.tickets.removeFile(a.filename)}
            {...iconOnly("remove")}
            onClick={() => setConfirm(true)}
            disabled={people.readOnly || !people.online}
            className="press hit grid size-11 shrink-0 place-items-center rounded-lg text-ink-3 hover:text-accent"
          >
            <X size={16} aria-hidden />
          </button>
        )
      )}
    </li>
  );
}

/**
 * Tickets for a booked item: open them, or add a PDF / screenshot / wallet pass.
 * Hidden until file storage is connected (R2), and for anyone who isn't a traveler.
 */
export function Tickets({ targetId }: { targetId: string }) {
  const people = usePeople();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const files = people.filesFor(targetId);
  if (!people.isTraveler || (!people.state?.triage?.files_enabled && files.length === 0)) return null;

  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const f of Array.from(list)) {
        if (f.size > ATTACHMENT_MAX_BYTES) {
          toast.error(t.collab.tickets.tooBig(f.name));
          continue;
        }
        await people.uploadFile(targetId, f);
      }
      toast.success(t.collab.tickets.added);
    } catch {
      /* toast shown */
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="grid grid-cols-1 gap-1.5">
      {files.length > 0 && (
        <ul className="grid grid-cols-1 gap-1.5" aria-label={t.collab.tickets.list}>
          {files.map((a) => (
            <FileRow key={a.id} a={a} canRemove={people.isMe(a.user_id, a.user) || people.viewer?.admin} />
          ))}
        </ul>
      )}
      {people.state?.triage?.files_enabled && (
        <>
          <input ref={input} type="file" multiple accept={[...ATTACHMENT_TYPES, ".pkpass"].join(",")} className="sr-only" onChange={(e) => add(e.target.files)} tabIndex={-1} aria-hidden />
          <button type="button" onClick={() => input.current?.click()} disabled={busy || people.readOnly || !people.online} className="btn btn-ghost btn-sm -ml-2 self-start">
            {busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Paperclip size={14} aria-hidden />}
            {files.length ? t.collab.tickets.addAnother : t.collab.tickets.add}
          </button>
        </>
      )}
    </div>
  );
}
