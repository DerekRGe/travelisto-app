import { useMemo } from "react";
import type { Day } from "@/shared/schema";
import { useContent } from "@/lib/content";
import { citySlug, useItemIndex, type IndexedItem } from "@/lib/items";

/** Places that share a guide/hub, e.g. { gateway: ["gateway", "town"] }: an arrival gateway and where we sleep. */
const GROUPS: Record<string, string[]> = {};
export const cityGroup = (slug: string) => GROUPS[slug] ?? [slug];

/** Slug of the markdown guide for a city (destinations/<slug>). */
export const guideSlug = (slug: string) => `destinations/${GROUPS[slug]?.join("-") ?? slug}`;

export interface CityItems {
  hotels: IndexedItem[];
  food: IndexedItem[];
  experiences: IndexedItem[];
  shops: IndexedItem[];
  places: IndexedItem[];
  days: Day[];
}

/** Everything we have for a city, by kind. `group` includes sibling cities (pinegrove+riverbend). */
export function useCityItems(slug: string, group = false): CityItems {
  const index = useItemIndex();
  const { data } = useContent();
  return useMemo(() => {
    const slugs = group ? cityGroup(slug) : [slug];
    const all = [...index.values()].filter((i) => i.city && slugs.includes(citySlug(i.city)));
    const of = (k: IndexedItem["kind"]) => all.filter((i) => i.kind === k);
    const days = (data?.days ?? []).filter((d) => slugs.includes(citySlug(d.city))).sort((a, b) => a.date.localeCompare(b.date));
    return { hotels: of("hotel"), food: of("restaurant"), experiences: of("experience"), shops: of("shop"), places: live(of("place")), days };
  }, [index, data, slug, group]);
}

export const live = (list: IndexedItem[]) => list.filter((i) => i.status !== "rejected");
