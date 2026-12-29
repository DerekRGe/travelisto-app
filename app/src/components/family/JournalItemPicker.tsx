/**
 * Links a post to the plan, one or several items (dinner, then the show): what's linked shows as removable chips,
 * that day's plan is one tap away, and search finds anything else.
 */
import { Plus, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { dayItems, searchItems } from "@/lib/journal-items";
import { useItemIndex } from "@/lib/items";
import { isImeComposing } from "@/lib/keys";
import { JOURNAL_ITEMS_PER_POST, type JournalItem } from "@/shared/api";
import { JournalItemLine } from "./JournalPostCard";
import { iconOnly } from "@/components/ui/iconOnly";

export function JournalItemPicker({ date, value, onChange }: { date: string; value: JournalItem[]; onChange: (items: JournalItem[]) => void }) {
  const { data } = useContent();
  const index = useItemIndex();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const j = t.family.journal;
  const linked = useMemo(() => new Set(value.map((x) => x.id)), [value]);
  const today = useMemo(() => dayItems(data, index, date).filter((x) => !linked.has(x.id)), [data, index, date, linked]);
  const results = useMemo(() => searchItems(index, query).filter((x) => !linked.has(x.id)), [index, query, linked]);
  const full = value.length >= JOURNAL_ITEMS_PER_POST;
  const searching = query.trim().length > 0;
  const open = searching && results.length > 0;
  useEffect(() => {
    if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [open, active, id]);
  const pick = (item: JournalItem) => {
    if (!linked.has(item.id) && !full) onChange([...value, item]);
    setQuery("");
    setActive(0);
  };
  const unlink = (item: JournalItem) => {
    onChange(value.filter((x) => x.id !== item.id));
    // Focus stays in the picker rather than falling to the page.
    document.getElementById(id)?.focus();
  };
  return (
    <div className="space-y-2.5">
      {value.length > 0 && (
        <ul aria-label={j.linkedLabel} className="space-y-1.5">
          {value.map((item) => (
            <li key={item.id} className="flex items-center gap-3 rounded-xl bg-sunken/70 p-2">
              <JournalItemLine item={item} />
              <button type="button" className="btn btn-ghost size-11 shrink-0 rounded-full p-0" aria-label={j.clearLink(item.name)} title={j.clearLink(item.name)} {...iconOnly("remove")} onClick={() => unlink(item)}>
                <X size={16} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-sm text-ink-3">{j.linkFull(JOURNAL_ITEMS_PER_POST)}</p>
      ) : (
        <>
          {!searching && today.length > 0 && (
            <div role="group" aria-labelledby={`${id}-today`}>
              <p id={`${id}-today`} className="label">
                {j.onThisDay}
              </p>
              <div className="flex flex-wrap gap-2">
                {today.map((item) => (
                  <button key={item.id} type="button" className="chip press hit max-w-full gap-1 border-line-strong bg-card text-ink-2 hover:border-ink-3" aria-label={j.addLink(item.name)} onClick={() => pick(item)}>
                    <Plus size={13} className="shrink-0" aria-hidden />
                    <span className="truncate">{item.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              id={id}
              className="field w-full pl-9"
              role="combobox"
              aria-label={j.linkLabel}
              aria-expanded={open}
              aria-controls={open ? `${id}-list` : undefined}
              aria-autocomplete="list"
              aria-activedescendant={open && results[active] ? `${id}-${active}` : undefined}
              autoComplete="off"
              enterKeyHint="search"
              placeholder={value.length ? j.linkSearchMore : j.linkSearch}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (isImeComposing(e)) {
                  if (e.key === "Enter") e.preventDefault(); // confirms the character, never picks or submits
                  return;
                }
                if (e.key === "ArrowDown" && open) setActive((active + 1) % results.length);
                else if (e.key === "ArrowUp" && open) setActive((active - 1 + results.length) % results.length);
                else if (e.key === "Enter" && open && results[active]) pick(results[active]);
                else if (e.key === "Enter") {
                  // Nothing to pick: Enter here must not post the form.
                } else if (e.key === "Escape" && query) setQuery("");
                else return;
                e.preventDefault();
                // Escape that only clears the search must not close the sheet too.
                if (e.key === "Escape") e.stopPropagation();
              }}
            />
          </div>
          {searching &&
            (open ? (
              <ul id={`${id}-list`} role="listbox" aria-label={j.linkLabel} className="max-h-72 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {results.map((item, i) => (
                  // Keyboard users pick from the input (combobox pattern); this is the pointer route.
                  <li key={item.id} id={`${id}-${i}`} role="option" aria-selected={i === active} className={`flex cursor-pointer items-center gap-3 p-2 ${i === active ? "bg-sunken" : ""}`} onClick={() => pick(item)}>
                    <JournalItemLine item={item} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-3">{j.linkNone}</p>
            ))}
        </>
      )}
    </div>
  );
}
