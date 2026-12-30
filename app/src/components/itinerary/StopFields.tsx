/**
 * The fields that name a typed-in stop, shared by the add dialog (./AddStop.tsx, "Type a name") and the rename dialog
 * (./StopEdits.tsx): its name, its local-script name, its kind and, where `where` is given, "Where".
 *
 *   <StopNameFields title={title} onTitle={setTitle} zh={zh} onZh={setZh} kind={kind} onKind={setKind} where={address} onWhere={setAddress} />
 */
import { useId } from "react";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { noAssistant } from "@/lib/assistant";
import { useOptionalPeople } from "@/lib/people";
import { ADDED_STOP_KINDS, type AddedStopKind } from "@/shared/stop-edits";
import { tripSettings } from "@/shared/trip-settings";

const e = () => t.itinerary.edits;

export function StopNameFields({
  title,
  onTitle,
  zh,
  onZh,
  kind,
  onKind,
  where,
  onWhere,
}: {
  title: string;
  onTitle: (v: string) => void;
  zh: string;
  onZh: (v: string) => void;
  kind: AddedStopKind;
  onKind: (v: AddedStopKind) => void;
  /** "Where" (an address a traveler types): left out when `onWhere` is. */
  where?: string;
  onWhere?: (v: string) => void;
}) {
  const hint = useId();
  const byHand = noAssistant(useOptionalPeople()?.state?.triage);
  return (
    <>
      <label className="block text-sm font-medium text-ink">
        {e().nameLabel}
        <input className="field mt-1.5 min-h-11" value={title} maxLength={120} placeholder={e().namePlaceholder} onChange={(x) => onTitle(x.target.value)} />
      </label>
      <label className="block text-sm font-medium text-ink">
        {e().zhLabel}
        <input className="field mt-1.5 min-h-11" lang={tripSettings().localScript?.lang} value={zh} maxLength={60} onChange={(x) => onZh(x.target.value)} />
      </label>
      <div>
        <p className="mb-1.5 text-sm font-medium text-ink">{e().kindLabel}</p>
        <Segmented<AddedStopKind> label={e().kindLabel} value={kind} onChange={onKind} size="sm" options={ADDED_STOP_KINDS.map((k) => ({ id: k, label: e().kinds[k] }))} />
      </div>
      {onWhere && (
        <div>
          <label className="block text-sm font-medium text-ink">
            {t.capture.event.where}
            <input className="field mt-1.5 min-h-11" value={where ?? ""} maxLength={200} placeholder={t.capture.event.wherePlaceholder} autoComplete="off" aria-describedby={hint} onChange={(x) => onWhere(x.target.value)} />
          </label>
          <p id={hint} className="mt-1 text-xs text-ink-3">
            {byHand ? t.byHand.whereHint : t.capture.event.whereHint}
          </p>
        </div>
      )}
    </>
  );
}
