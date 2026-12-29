/**
 * "How long": the planned length of a stop being added or retimed (src/shared/duration.ts). Chips for the place's
 * recommended time ("Recommended: 2 h", or plain "Recommended" before a place is picked), 30 min to 3 h, "Until…"
 * (an end time of your own) and "No set time" (only a start). A block needs an end, so it has no "No set time".
 *
 *   const [len, setLen] = useState<Length>(initialLength(stop.time, stop.end, rec));
 *   <HowLong value={len} onChange={setLen} start={time} recommended={rec} />
 *   endFor(len, time, rec)   // "15:30" | "" (no set end) | undefined (can't tell yet: no start)
 */
import clsx from "clsx";
import { useId } from "react";
import { t } from "@/i18n";
import { addMinutes, minutesBetween } from "@/shared/duration";

export type Length = { kind: "rec" } | { kind: "min"; min: number } | { kind: "until"; end: string } | { kind: "none" };

export const QUICK_LENGTHS = [30, 60, 90, 120, 180] as const;
const HHMM = /^\d{2}:\d{2}$/;

/** The end a length gives from `start`: "HH:MM", "" for no set end, undefined when it needs a start it hasn't got. */
export function endFor(len: Length, start: string | undefined, recommended?: number): string | undefined {
  if (len.kind === "none") return "";
  if (len.kind === "until") return HHMM.test(len.end) ? len.end : undefined;
  const min = len.kind === "min" ? len.min : recommended;
  if (len.kind === "rec" && !min) return "";
  if (!start || !HHMM.test(start) || !min) return undefined;
  return addMinutes(start, min);
}

/** The choice that matches a stop's current start and end (an exact quick length, the recommended one, or Until). */
export function initialLength(start: string | undefined, end: string | undefined, recommended?: number, required = false): Length {
  const min = minutesBetween(start, end);
  if (end && min !== undefined && min > 0) {
    if (recommended && min === recommended) return { kind: "rec" };
    if ((QUICK_LENGTHS as readonly number[]).includes(min)) return { kind: "min", min };
    return { kind: "until", end };
  }
  if (recommended) return { kind: "rec" };
  return required ? { kind: "min", min: 120 } : { kind: "none" };
}

const same = (a: Length, b: Length) => a.kind === b.kind && (a.kind !== "min" || a.min === (b as { min: number }).min);

export function HowLong({
  value,
  onChange,
  start,
  recommended,
  recommendedAny = false,
  required = false,
}: {
  value: Length;
  onChange: (len: Length) => void;
  start?: string;
  /** The place's usual visit length in minutes, when known. */
  recommended?: number;
  /** Offer "Recommended" before a place is picked (the list of the add dialog): its own length, when it has one. */
  recommendedAny?: boolean;
  /** A block: an end is needed. */
  required?: boolean;
}) {
  const e = t.itinerary.edits;
  const label = useId();
  const untilId = useId();
  const chip = (on: boolean) => clsx("chip press", on ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3");
  const options: { len: Length; text: string }[] = [
    ...(recommended ? [{ len: { kind: "rec" } as Length, text: e.recommended(e.length(recommended)) }] : recommendedAny ? [{ len: { kind: "rec" } as Length, text: e.recommendedAny }] : []),
    ...QUICK_LENGTHS.filter((m) => m !== recommended).map((min) => ({ len: { kind: "min", min } as Length, text: e.length(min) })),
  ];
  const untilEnd = value.kind === "until" ? value.end : (endFor(value, start, recommended) ?? "");
  return (
    <div role="group" aria-labelledby={label}>
      <p id={label} className="mb-1.5 text-sm font-medium text-ink">
        {e.howLong}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button key={o.text} type="button" aria-pressed={same(value, o.len)} onClick={() => onChange(o.len)} className={chip(same(value, o.len))}>
            {o.text}
          </button>
        ))}
        <button type="button" aria-pressed={value.kind === "until"} onClick={() => onChange({ kind: "until", end: untilEnd })} className={chip(value.kind === "until")}>
          {e.until}
        </button>
        {!required && (
          <button type="button" aria-pressed={value.kind === "none"} onClick={() => onChange({ kind: "none" })} className={chip(value.kind === "none")}>
            {e.noSetTime}
          </button>
        )}
      </div>
      {value.kind === "until" && (
        <label htmlFor={untilId} className="mt-2 block text-sm font-medium text-ink">
          {e.endLabel}
          <input id={untilId} type="time" className="field mt-1.5 min-h-11" value={value.end} onChange={(x) => onChange({ kind: "until", end: x.target.value })} />
        </label>
      )}
      {recommendedAny && !recommended && value.kind === "rec" && <p className="mt-1.5 text-xs text-ink-3">{e.recommendedAnyHint}</p>}
    </div>
  );
}
