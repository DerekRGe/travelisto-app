/**
 * Names on journal posts and the family day lists in the reader's language (post-trip F3). A post keeps the English
 * name its item had when it was written; the reader sees the name from the plan they loaded (the Spanish plan for a
 * Spanish reader), and the stored one only if the item has since left the plan.
 */
import { useCallback } from "react";
import { cityName, useCities, useItemIndex } from "@/lib/items";
import type { JournalItem } from "@/shared/api";

/** An item's name from the loaded (localized) plan, else the name the post stored. */
export function useItemLabel() {
  const index = useItemIndex();
  return useCallback((item: Pick<JournalItem, "id" | "name">) => index.get(item.id)?.name_en || item.name, [index]);
}

/** A city's name from the loaded (localized) plan, and its Chinese. */
export function useCityLabel() {
  const cities = useCities();
  return useCallback((slug: string | undefined) => {
    const c = cityName(cities, slug);
    return { name: c.en, zh: c.zh };
  }, [cities]);
}
