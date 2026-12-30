import { ArrowDown, ArrowUp, ChevronRight, Plus } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Link } from "react-router";
import { useSwitch } from "@/lib/switches";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { useDraft } from "@/lib/plan-draft";
import type { Collection } from "@/lib/plan-fields";
import { editHref } from "@/lib/plan-links";
import { filterRows, listRows, moved } from "@/lib/plan-lists";
import { usePlanWrite } from "@/lib/plan-writes";
import { EmptyState } from "../EmptyState";
import { SkeletonList } from "../Skeleton";
import { optionLabel } from "./FieldInput";
import { iconOnly } from "@/components/ui/iconOnly";

/** Whether the list can be put in another order by hand: the rows have a place in their collection. */
const ORDERED = new Set(["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places", "prep-tasks", "prep-tips", "budget", "images", "aliases", "retired-facts"]);

/** The rows of one kind: search, filter by status and city, Add, and where order matters, move a row up or down. */
export function ListView({ c }: { c: Collection }) {
  const { data, status, reload } = useDraft();
  // A day is changed on the day itself (roadmap E.7).
  const dayPages = useSwitch("day-in-place") && c.id === "days";
  const people = usePeople();
  const write = usePlanWrite();
  const [query, setQuery] = useState("");
  const [state, setState] = useState("");
  const [city, setCity] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  const rows = useMemo(() => (data ? listRows(c.id, data) : []), [data, c.id]);
  const owned = !c.ownerOnly || people.viewer?.admin;

  if (!data) {
    return status === "error" ? (
      <EmptyState title={t.planEdit.draft.loadFailed} action={<button type="button" onClick={reload} className="btn btn-primary">{t.common.retry}</button>} />
    ) : (
      <SkeletonList rows={5} rowClassName="h-16" />
    );
  }

  const statuses = [...new Set(rows.map((r) => r.status).filter((s): s is string => !!s))];
  const cities = [...new Set(rows.map((r) => r.city).filter((s): s is string => !!s))].sort();
  const shown = filterRows(rows, query, state, city);
  const filtering = shown.length !== rows.length;
  const canOrder = ORDERED.has(c.id) && !filtering && !!owned && !people.readOnly;
  const keys = rows.map((r) => r.key);
  const singular = t.planEdit.singular[c.id];

  const move = async (key: string, by: -1 | 1) => {
    setBusy(true);
    try {
      await write({ type: "order", coll: c.id, ids: moved(keys, key, by) });
    } catch {
      /* the queue has said why */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <label htmlFor={`${id}-q`} className="label">
            {t.planEdit.list.search}
          </label>
          <input id={`${id}-q`} className="field" type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
        </div>
        {statuses.length > 1 && (
          <div>
            <label htmlFor={`${id}-s`} className="label">
              {t.planEdit.list.status}
            </label>
            <select id={`${id}-s`} className="field" value={state} onChange={(e) => setState(e.target.value)}>
              <option value="">{t.planEdit.list.all}</option>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {optionLabel(s)}
                </option>
              ))}
            </select>
          </div>
        )}
        {cities.length > 1 && (
          <div>
            <label htmlFor={`${id}-c`} className="label">
              {t.planEdit.list.city}
            </label>
            <select id={`${id}-c`} className="field" value={city} onChange={(e) => setCity(e.target.value)}>
              <option value="">{t.planEdit.list.all}</option>
              {cities.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </div>
        )}
        {!c.editOnly && owned && (
          <Link to={editHref(c.id, "")} className="btn btn-primary">
            <Plus size={16} aria-hidden /> {t.planEdit.list.add(singular)}
          </Link>
        )}
      </div>

      <p className="mb-2 text-meta text-ink-3" aria-live="polite">
        {t.planEdit.list.count(shown.length, rows.length)}
      </p>

      {rows.length === 0 ? (
        <EmptyState title={t.planEdit.list.empty(t.planEdit.collections[c.id].toLowerCase())} body={t.planEdit.list.follows} />
      ) : shown.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-3">{t.planEdit.list.noMatch}</p>
      ) : (
        <ul className="grid grid-cols-1 gap-2">
          {shown.map((r, i) => (
            <li key={r.key} className="card flex items-center gap-1 pr-1">
              <Link to={dayPages ? `/itinerary/${r.key}` : editHref(c.id, r.key)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl px-3 py-2 hover:bg-sunken/60">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium text-ink">{r.name || t.planEdit.list.noName}</span>
                  {(r.sub || r.status) && (
                    <span className="block truncate text-meta text-ink-3">
                      {r.status && <span className="mr-2 font-medium text-ink-2">{optionLabel(r.status)}</span>}
                      {r.sub}
                    </span>
                  )}
                </span>
                <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
              </Link>
              {/* What the Day page does not hold; it is also the one way to a day that is only in the draft. */}
              {dayPages && (
                <Link to={editHref(c.id, r.key)} aria-label={`${t.itinerary.inPlace.detailsShort}: ${r.name || r.key}`} title={t.itinerary.inPlace.details} className="btn btn-ghost btn-sm min-h-11 shrink-0">
                  {t.itinerary.inPlace.detailsShort}
                </Link>
              )}
              {canOrder && (
                <span className="flex shrink-0 flex-col sm:flex-row">
                  <button type="button" disabled={busy || i === 0} onClick={() => void move(r.key, -1)} aria-label={t.planEdit.list.moveUp(r.name)} title={t.planEdit.list.moveUp(r.name)} {...iconOnly("move")} className="press hit grid size-9 place-items-center text-ink-3 hover:text-ink disabled:opacity-30 sm:size-11">
                    <ArrowUp size={16} aria-hidden />
                  </button>
                  <button type="button" disabled={busy || i === shown.length - 1} onClick={() => void move(r.key, 1)} aria-label={t.planEdit.list.moveDown(r.name)} title={t.planEdit.list.moveDown(r.name)} {...iconOnly("move")} className="press hit grid size-9 place-items-center text-ink-3 hover:text-ink disabled:opacity-30 sm:size-11">
                    <ArrowDown size={16} aria-hidden />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
