/**
 * Map categories: one colour per kind of place, used by every map pin, the Map page's layer chips and the Near
 * list's dots, so a meal reads as food wherever it is plotted. The colours are CSS tokens (`--cat-*` in index.css,
 * lighter in dark mode; filled pins keep the light fills so their white icons stay readable). Status never changes
 * the hue: a planned or chosen place is a filled pin, an option is an outlined one (MapPin `look: "outline"`).
 *
 *   categoryOf(index.get(stop.ref), stop.kind)   // "food"
 *   CATEGORY[cat].color                          // "var(--cat-food)"
 */
import type { IndexedItem } from "@/lib/items";
import type { Experience, Place } from "@/shared/schema";
import type { PinIcon } from "./icons";

export type Category = "hotel" | "food" | "sight" | "shop" | "transport" | "pickup" | "place";

export const CATEGORY: Record<Category, { color: string; icon: PinIcon }> = {
  hotel: { color: "var(--cat-hotel)", icon: "hotel" },
  food: { color: "var(--cat-food)", icon: "food" },
  sight: { color: "var(--cat-sight)", icon: "sight" },
  shop: { color: "var(--cat-shop)", icon: "shop" },
  transport: { color: "var(--cat-transport)", icon: "station" },
  pickup: { color: "var(--cat-pickup)", icon: "pickup" },
  place: { color: "var(--cat-place)", icon: "city" },
};

/** A day file's stop kind, for a stop whose item doesn't say (a place of kind "other", or no item). */
const STOP_KIND: Record<string, Category> = { meal: "food", shopping: "shop", sight: "sight", show: "sight", activity: "sight", hotel: "hotel", transport: "transport" };

const fromStop = (k?: string): Category | undefined => (k ? STOP_KIND[k] : undefined);

/** The category of a data item (and, as a fallback, of the day's stop that points at it). */
export function categoryOf(item: Pick<IndexedItem, "kind" | "item"> | undefined, stopKind?: string): Category {
  switch (item?.kind) {
    case "hotel":
      return "hotel";
    case "restaurant":
      return "food";
    case "experience":
      return "sight";
    case "shop":
      return "shop";
    case "transport":
      return "transport";
    case "place": {
      const k = (item.item as Place | undefined)?.kind;
      if (k === "pickup") return "pickup";
      if (k === "station" || k === "airport") return "transport";
      if (k === "hotel") return "hotel";
      // An area can be where lunch or the shopping happens: the stop says which.
      if (k === "sight" || k === "area") return fromStop(stopKind) ?? "sight";
      return fromStop(stopKind) ?? "place";
    }
  }
  return fromStop(stopKind) ?? "place";
}

/** The icon inside an unnumbered pin: an experience that is a sight gets the landmark, others the ticket. */
export function iconOf(item: Pick<IndexedItem, "kind" | "item"> | undefined, cat: Category): PinIcon {
  if (item?.kind === "experience") return (item.item as Experience | undefined)?.kind === "sight" ? "sight" : "ticket";
  if (item?.kind === "place") {
    const k = (item.item as Place | undefined)?.kind;
    if (k === "airport") return "airport";
    if (k === "station") return "station";
  }
  return CATEGORY[cat].icon;
}
