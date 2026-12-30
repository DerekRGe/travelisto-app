import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { t } from "@/i18n";
import { type Field, stopFields } from "@/lib/plan-fields";
import { nameOfItem } from "@/lib/plan-names";
import type { Stop, StopsAction } from "@/lib/plan-stops";
import { Disclosure } from "../Disclosure";
import { FieldInput, usePlanChoices } from "./FieldInput";
import { iconOnly } from "@/components/ui/iconOnly";

/** The kind a stop gets when it is about an item of this collection and has none yet. */
const KIND_OF: Record<string, string> = { hotels: "hotel", restaurants: "meal", shopping: "shopping", experiences: "activity", transport: "transport", destinations: "sight", places: "sight" };

/** A stop's value in a form field: text, with the list fields one id per line and the tick as "true". */
const asText = (s: Stop, key: string): string => {
  const v = (s as unknown as Record<string, unknown>)[key];
  return Array.isArray(v) ? v.join("\n") : v === true ? "true" : typeof v === "string" ? v : "";
};
const fromText = (key: string, v: string): Partial<Stop> => {
  if (key === "refs") return { refs: v.split("\n").map((s) => s.trim()).filter(Boolean) };
  if (key === "optional") return { optional: v === "true" };
  return { [key]: v } as Partial<Stop>;
};

/**
 * A day's stops, in order: each a card with its time and title, buttons to move it up or down (by keyboard and thumb: no dragging
 * needed) and remove it, and under Edit its other fields. `errors` are the server's messages by path (`stops.2.time`).
 */
export function StopsEditor({ stops, dispatch, errors }: { stops: Stop[]; dispatch: (a: StopsAction) => void; errors: Record<string, string> }) {
  const fields = useMemo(() => stopFields(), []);
  const [open, setOpen] = useState<number | null>(null);
  const { source } = usePlanChoices();
  const id = useId();

  /** Move a stop by one place. The focus goes with it (cards have no id of their own, so the browser would leave it on the old place). */
  const move = (i: number, by: -1 | 1) => {
    dispatch({ type: "move", index: i, by });
    setOpen(open === i ? i + by : open === i + by ? i : open);
    const to = i + by;
    const last = stops.length - 1;
    // At the end of the list that direction is switched off: the other button is the one to land on.
    const dir = by === -1 ? (to === 0 ? "down" : "up") : to === last ? "up" : "down";
    requestAnimationFrame(() => document.getElementById(`${id}-${to}-${dir}`)?.focus());
  };

  const add = () => {
    dispatch({ type: "add", stop: { title: "" } });
    setOpen(stops.length);
  };

  return (
    <section aria-labelledby={`${id}-h`} className="grid grid-cols-1 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 id={`${id}-h`} className="font-display text-lg font-medium text-ink">
            {t.planEdit.stops.title}
          </h3>
          <p className="text-meta text-ink-3">{t.planEdit.stops.lede}</p>
        </div>
        <button type="button" onClick={add} className="btn btn-secondary btn-sm">
          <Plus size={14} aria-hidden /> {t.planEdit.stops.add}
        </button>
      </div>
      {stops.length === 0 && <p className="rounded-xl border border-dashed border-line-strong px-3 py-4 text-center text-sm text-ink-3">{t.planEdit.stops.empty}</p>}
      <ol className="grid grid-cols-1 gap-2">
        {stops.map((s, i) => {
          const isOpen = open === i;
          const label = s.title || t.planEdit.stops.untitled;
          const hasError = Object.keys(errors).some((k) => k.startsWith(`stops.${i}.`));
          // A block's places are what it is; a field with a problem is always in sight.
          const upFront = (f: Field) => !f.more || !!errors[`stops.${i}.${f.key}`] || (f.key === "refs" && !!s.refs);
          const one = (f: Field) => (
                    <div key={f.key} className={f.control === "longtext" || f.control === "itemrefs" || f.key === "title" ? "sm:col-span-2" : undefined}>
                      <FieldInput
                        field={f}
                        scope="stop"
                        id={`${id}-${i}-${f.key}`}
                        value={asText(s, f.key)}
                        error={errors[`stops.${i}.${f.key}`]}
                        onChange={(v) => {
                          const patch = fromText(f.key, v);
                          // Pointing a stop at an item names it and gives it a kind, when it has none yet.
                          if (f.key === "ref" && v && source) {
                            if (!s.title.trim()) patch.title = nameOfItem(source, v);
                            const coll = (Object.entries(source.items).find(([, t]) => t.rows.some((r) => r.id === v)) ?? [])[0];
                            if (!s.kind && coll && KIND_OF[coll]) patch.kind = KIND_OF[coll];
                          }
                          dispatch({ type: "change", index: i, patch });
                        }}
                      />
                    </div>
                  );
          return (
            // Position, not identity: a stop has no id of its own, and its card closes when the list moves.
            // biome-ignore lint/suspicious/noArrayIndexKey: stops have no id
            <li key={i} className="card px-3 py-2" aria-label={t.planEdit.stops.stop(i + 1, s.title)}>
              <div className="flex items-center gap-1">
                <button type="button" aria-expanded={isOpen} aria-controls={`${id}-${i}`} onClick={() => setOpen(isOpen ? null : i)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
                  <ChevronDown size={16} className={`shrink-0 text-ink-3 transition-transform ${isOpen ? "rotate-180" : ""}`} aria-hidden />
                  <span className="w-14 shrink-0 text-sm tabular-nums text-ink-3">{s.time ?? ""}</span>
                  <span className={`min-w-0 flex-1 truncate text-base font-medium ${hasError ? "text-accent" : "text-ink"}`}>{label}</span>
                </button>
                <button id={`${id}-${i}-up`} type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t.planEdit.stops.up(s.title)} title={t.planEdit.stops.up(s.title)} {...iconOnly("move")} className="press hit grid size-11 shrink-0 place-items-center text-ink-3 hover:text-ink disabled:opacity-30">
                  <ArrowUp size={16} aria-hidden />
                </button>
                <button id={`${id}-${i}-down`} type="button" disabled={i === stops.length - 1} onClick={() => move(i, 1)} aria-label={t.planEdit.stops.down(s.title)} title={t.planEdit.stops.down(s.title)} {...iconOnly("move")} className="press hit grid size-11 shrink-0 place-items-center text-ink-3 hover:text-ink disabled:opacity-30">
                  <ArrowDown size={16} aria-hidden />
                </button>
                <button type="button" onClick={() => { dispatch({ type: "remove", index: i }); setOpen(null); }} aria-label={t.planEdit.stops.remove(s.title)} title={t.planEdit.stops.remove(s.title)} {...iconOnly("remove")} className="press hit grid size-11 shrink-0 place-items-center text-ink-3 hover:text-accent">
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
              {isOpen && (
                <div id={`${id}-${i}`} className="mt-2 grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2">
                  {fields.filter(upFront).map(one)}
                  <Disclosure key={String(fields.some((f) => !!f.more && upFront(f)))} title={t.planEdit.form.more} className="sm:col-span-2">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{fields.filter((f) => !upFront(f)).map(one)}</div>
                  </Disclosure>
                  <div className="sm:col-span-2">
                    <button type="button" onClick={() => setOpen(null)} className="btn btn-ghost btn-sm">
                      {t.planEdit.stops.done}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
