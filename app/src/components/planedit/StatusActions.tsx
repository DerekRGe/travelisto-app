import { Check, RotateCcw, Star, X } from "lucide-react";
import { useId, useState } from "react";
import { t } from "@/i18n";
import { actionsFor, type StatusAction } from "@/lib/plan-status";
import { Dialog, DialogCancel } from "../Dialog";
import { formFieldLabel } from "@/lib/plan-field-label";
import { optionLabel } from "./FieldInput";

const ICON = { choose: Check, shortlist: Star, reject: X, restore: RotateCcw } as const;

/**
 * Choose, Shortlist, Reject: how a row with a status changes (never a delete). Reject asks why first, in a dialog, and will not go
 * on without a reason: a decided-against option stays in the plan with its reason and the day.
 */
export function StatusActions({ status, options, busy, onAct }: { status: string; options: readonly string[]; busy: boolean; onAct: (action: StatusAction, reason?: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const id = useId();
  const word: Record<StatusAction, string> = { choose: t.planEdit.status.choose, shortlist: t.planEdit.status.shortlist, reject: t.planEdit.status.reject, restore: t.planEdit.status.restore };

  const confirm = () => {
    if (!reason.trim()) {
      setMissing(true);
      document.getElementById(`${id}-reason`)?.focus();
      return;
    }
    setAsking(false);
    onAct("reject", reason.trim());
    setReason("");
    setMissing(false);
  };

  return (
    <section aria-label={formFieldLabel("status")} className="rounded-2xl border border-line px-3.5 py-3">
      <p className="mb-2 text-sm text-ink-2">
        <span className="font-semibold text-ink">{t.planEdit.status.now}: </span>
        {optionLabel(status || "suggested")}
      </p>
      <div className="flex flex-wrap gap-2">
        {actionsFor(status || "suggested", options).map((a) => {
          const Icon = ICON[a];
          return (
            <button key={a} type="button" disabled={busy} onClick={() => (a === "reject" ? setAsking(true) : onAct(a))} className="btn btn-secondary btn-sm">
              <Icon size={14} aria-hidden /> {word[a]}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-meta text-ink-3">{["booked", "confirmed"].includes(status) ? t.planEdit.status.booked : t.planEdit.status.neverDeleted}</p>

      <Dialog
        open={asking}
        onClose={() => {
          setAsking(false);
          setMissing(false);
        }}
        title={t.planEdit.status.rejectTitle}
        footer={
          <>
            <DialogCancel />
            <button type="button" onClick={confirm} className="btn btn-primary">
              {t.planEdit.status.confirmReject}
            </button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-2">{t.planEdit.status.rejectBody}</p>
        <label htmlFor={`${id}-reason`} className="label">
          {t.planEdit.status.reason}
        </label>
        <textarea
          id={`${id}-reason`}
          className="field"
          rows={3}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (e.target.value.trim()) setMissing(false);
          }}
          aria-invalid={missing || undefined}
          aria-describedby={missing ? `${id}-reason-err` : undefined}
          aria-required
        />
        {missing && (
          <p id={`${id}-reason-err`} role="alert" className="mt-1 text-sm problem">
            {t.planEdit.status.reasonRequired}
          </p>
        )}
      </Dialog>
    </section>
  );
}
