/** The ready-to-send invite for a relative, in their language: Share (the phone's share sheet) and Copy. */
import { Check, Copy, Share2 } from "lucide-react";
import { useState } from "react";
import { t } from "@/i18n";
import { toast } from "@/lib/toast";
import type { FamilyInvite } from "@/shared/api";

export function InviteCard({ name, invite, pending, onDone }: { name: string; invite: FamilyInvite; pending: boolean; onDone?: () => void }) {
  const [copied, setCopied] = useState(false);
  const f = t.home.family.invite;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(invite.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error(f.shareFailed);
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: invite.subject, text: invite.text });
    } catch (e) {
      // Closing the share sheet is not a failure.
      if ((e as Error).name !== "AbortError") toast.error(f.shareFailed);
    }
  };
  return (
    <section className="card grid gap-3 p-4 sm:p-5" aria-label={f.show}>
      <h2 className="font-display text-xl font-medium">{f.title(name)}</h2>
      <p className="text-sm text-ink-2">{f.lede}</p>
      {pending && <p className="text-sm text-ink-3">{f.pending}</p>}
      <textarea readOnly className="field min-h-48 text-sm" lang={invite.lang} value={invite.text} aria-label={f.show} onFocus={(e) => e.currentTarget.select()} />
      {invite.emailed && <p className="text-sm text-ink-2">{f.emailed}</p>}
      <div className="flex flex-wrap gap-2">
        {canShare && (
          <button type="button" className="btn btn-primary min-h-11" onClick={share}>
            <Share2 size={16} aria-hidden /> {f.share}
          </button>
        )}
        <button type="button" className={canShare ? "btn btn-secondary min-h-11" : "btn btn-primary min-h-11"} onClick={copy}>
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? f.copied : f.copy}
        </button>
        {onDone && (
          <button type="button" className="btn btn-ghost min-h-11" onClick={onDone}>
            {f.close}
          </button>
        )}
      </div>
    </section>
  );
}
