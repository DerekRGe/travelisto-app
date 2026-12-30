import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { useFinishByHand } from "@/lib/finish-by-hand";
import { usePeople } from "@/lib/people";
import type { BacklogItem, BacklogStatus } from "@/shared/api";

/** The statuses that still wait for someone to decide. */
const OPEN: readonly BacklogStatus[] = ["new", "triaging", "question", "needs-owner"];

/**
 * In an idea's sheet, where no assistant runs: the trip owner says it is in the plan, or not this time and why (a decided-against idea
 * keeps its reason). Undo is on the toast.
 */
export function FinishIdea({ item }: { item: BacklogItem }) {
  const people = usePeople();
  const allowed = useFinishByHand();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const { triggerRef } = useConfirmFocus(declining);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (declining) input.current?.focus();
  }, [declining]);
  if (!allowed || !OPEN.includes(item.status) || item.id.startsWith("tmp-")) return null;
  const f = t.byHand.finish;
  // What this person is looking at: the Worker refuses the close once someone else has decided (a write can wait on the phone).
  const seen = { status: item.status, resolution_note: item.resolution_note ?? "" };
  const inPlan = () =>
    // A question still on the idea has been settled: it must not read as the closing note.
    void people.updateBacklog(item.id, { status: "done", seen, ...(item.resolution_note ? { resolution_note: "" } : {}) }, { toast: f.inPlanDone }).catch(() => {});

  if (!declining)
    return (
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={inPlan}>
          {f.inPlan}
        </button>
        <button ref={triggerRef} type="button" className="btn btn-secondary btn-sm" onClick={() => setDeclining(true)}>
          {f.notThisTime}
        </button>
      </div>
    );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        // Closed here, so an Undo brings back the two buttons, not this form.
        setDeclining(false);
        void people.updateBacklog(item.id, { status: "declined", resolution_note: reason.trim(), seen }, { toast: f.declinedDone }).catch(() => {});
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-3">
        {f.why}
        <input ref={input} className="field font-normal text-ink" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} required />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeclining(false)}>
          {t.common.cancel}
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={!reason.trim()}>
          {f.notThisTime}
        </button>
      </div>
    </form>
  );
}
