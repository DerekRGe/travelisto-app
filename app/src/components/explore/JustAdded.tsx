import clsx from "clsx";
import { Sparkles } from "lucide-react";
import { t } from "@/i18n";
import { hasSpot } from "@/lib/items";
import { useOptionalPeople } from "@/lib/people";

/**
 * The mark on an Explore option someone added by hand, until the routine has filled it in (`explore_added` in the people layer's
 * state, src/shared/explore-added.ts: the one place that says so). "New · details coming", and "not on the map yet" when the row has
 * no place on the map (`hasSpot`, the same test the sheet's "Show on map" makes). In the highlight role with its own small mark, never colour alone (DESIGN.md).
 *
 *   <JustAdded item={restaurant} />            // on a card's second line
 *   <JustAdded item={restaurant} sentence />   // in the item's sheet: a full sentence
 */
export function useJustAdded(id: string): boolean {
  const people = useOptionalPeople();
  return !!people?.state?.explore_added?.some((e) => e.id === id && e.details_coming);
}

export function JustAdded({ item, sentence = false, className }: { item: { id: string; lat?: number | null; lng?: number | null }; sentence?: boolean; className?: string }) {
  const w = t.explore.justAdded;
  if (!useJustAdded(item.id)) return null;
  const plotted = hasSpot(item);
  if (sentence)
    return (
      <p data-just-added={item.id} className={clsx("flex items-start gap-1.5 text-sm leading-snug text-highlight", className)}>
        <Sparkles size={14} aria-hidden className="mt-0.5 shrink-0" />
        <span>{plotted ? w.sentence : w.sentenceNotOnMap}</span>
      </p>
    );
  return (
    <span data-just-added={item.id} className={clsx("inline-flex items-center gap-1 text-highlight", className)}>
      <Sparkles size={12} aria-hidden className="shrink-0" />
      {plotted ? w.mark : w.markNotOnMap}
    </span>
  );
}
