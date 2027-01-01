/**
 * What kind of stop it is, chosen by the picture the stop will show: one tile per kind, its icon over its word. For a stop someone typed in,
 * when it is added and whenever it is changed.
 *
 *   <KindPicker value={kind} onChange={setKind} />
 */
import clsx from "clsx";
import { useId } from "react";
import { t } from "@/i18n";
import { ADDED_STOP_KINDS, type AddedStopKind } from "@/shared/stop-edits";
import { addedKindIcon } from "./helpers";

export function KindPicker({ value, onChange }: { value: AddedStopKind | undefined; onChange: (k: AddedStopKind) => void }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-ink">{t.itinerary.edits.kindLabel}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2">
        {ADDED_STOP_KINDS.map((k) => {
          const Icon = addedKindIcon(k);
          const on = k === value;
          return (
            <label
              key={k}
              className={clsx(
                "press relative flex min-h-16 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-center text-meta leading-tight transition-colors duration-(--motion-fast) has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-ink",
                on ? "border-ink bg-sunken font-semibold text-ink ring-1 ring-ink ring-inset" : "border-line bg-paper font-medium text-ink-2 hover:border-line-strong",
              )}
            >
              <input type="radio" name={name} value={k} checked={on} onChange={() => onChange(k)} className="sr-only" />
              <Icon size={20} aria-hidden />
              {t.itinerary.edits.kinds[k]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
