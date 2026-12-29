import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { t } from "@/i18n";
import { toast } from "@/lib/toast";
import type { Issued } from "@/lib/members";

/**
 * A made invitation's link, ready to copy: always shown after sending, because an email can go astray, and the only way to hand
 * the link over when it could not be sent at all (the Worker answers 502 with the link in that case: `emailed` is false).
 */
export function LinkCard({ issued, onDone }: { issued: Issued; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const m = t.members;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(issued.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      toast.error(m.linkCopyFailed);
    }
  };
  return (
    <section className="card grid gap-3 p-4 sm:p-5" aria-label={m.invitedLink(issued.name)}>
      <h2 className="font-display text-xl font-medium">{m.invitedLink(issued.name)}</h2>
      {issued.emailed ? (
        <p role="status" className="text-sm text-ink-2">
          {m.invitedNow(issued.name)} {m.linkLead}
        </p>
      ) : (
        <p role="alert" className="text-sm problem">
          {m.linkNotEmailed}
        </p>
      )}
      <input readOnly className="field text-sm" value={issued.link} aria-label={m.linkLabel} onFocus={(e) => e.currentTarget.select()} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary min-h-11" onClick={copy}>
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? m.linkCopied : m.linkCopy}
        </button>
        <button type="button" className="btn btn-ghost min-h-11" onClick={onDone}>
          {m.linkDone}
        </button>
      </div>
    </section>
  );
}
