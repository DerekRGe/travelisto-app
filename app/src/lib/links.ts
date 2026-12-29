/**
 * Where a link goes for whoever is looking. Travelers get the feature pages; family get the part of
 * the itinerary it belongs to, because those pages are closed to them. Only what's in the viewer's
 * bundle has a link: undefined means there's nothing to open, so don't offer it.
 *
 *   const links = useRoleLinks();
 *   links.city("northgate")   // /destinations/northgate, or /itinerary#northgate for family
 *   links.item("bj-duck")   // /food#bj-duck, or /itinerary/2026-11-09#stop-bj-duck for family
 */
import { useMemo } from "react";
import { hashId, safeDecode } from "@/shared/safe-decode";
import type { ContentBundle } from "@/shared/schema";
import { useContent } from "./content";
import { tripChapters } from "./family-chapters";
import { nightsOf } from "./nights";
import { buildIndex, citySlug, destSlug, type IndexedItem } from "./items";
import { useOptionalPeople } from "./people";

export interface RoleLinks {
  day: (date: string) => string | undefined;
  city: (slug: string) => string | undefined;
  item: (id: string) => string | undefined;
}

/** The element a family link to a stop scrolls to. */
export const stopAnchor = (ref: string) => `stop-${ref}`;

function familyLinks(data: ContentBundle | undefined, index: Map<string, IndexedItem>): RoleLinks {
  const days = data?.days ?? [];
  const chapters = data ? tripChapters(data) : [];
  const nights = nightsOf(data);
  const dates = new Set(days.map((d) => d.date));
  const stopDay = new Map<string, string>();
  for (const d of days) for (const s of d.stops) if (s.ref && !stopDay.has(s.ref)) stopDay.set(s.ref, d.date);

  const city = (slug: string) => {
    const chapter = chapters.find((c) => citySlug(c.city) === slug);
    if (chapter) return `/itinerary#${chapter.city}`;
    // A day trip has no chapter of its own: open its day in the list.
    const day = days.find((d) => citySlug(d.city) === slug);
    return day && `/itinerary#day-${day.date}`;
  };
  const dayOf = (x: IndexedItem) => {
    if (x.kind === "hotel") return nights.list.find((n) => n.bed === x.id)?.date;
    if (x.kind === "transport") {
      const date = (x.item as { date?: string }).date;
      return date && dates.has(date) ? date : undefined;
    }
    return undefined;
  };
  return {
    day: (date) => (dates.has(date) ? `/itinerary/${date}` : undefined),
    city,
    item: (id) => {
      const x = index.get(id);
      if (!x) return undefined;
      const onStop = stopDay.get(id);
      if (onStop) return `/itinerary/${onStop}#${stopAnchor(id)}`;
      const date = dayOf(x);
      if (date) return `/itinerary/${date}`;
      return city(x.kind === "destination" ? destSlug(x as { id: string }) : citySlug(x.city));
    },
  };
}

function travelerLinks(index: Map<string, IndexedItem>): RoleLinks {
  return {
    day: (date) => `/itinerary/${date}`,
    city: (slug) => `/destinations/${slug}`,
    item: (id) => index.get(id)?.href,
  };
}

export function roleLinks(data: ContentBundle | undefined, isFamily: boolean): RoleLinks {
  const index = buildIndex(data);
  return isFamily ? familyLinks(data, index) : travelerLinks(index);
}

export function useRoleLinks(): RoleLinks {
  const { data } = useContent();
  const isFamily = useOptionalPeople()?.isFamily ?? false;
  return useMemo(() => roleLinks(data, isFamily), [data, isFamily]);
}

/** An old traveler link opened by a family member (a shared URL, a bookmark): the family page for the same thing, if there is one. */
export function familyRedirect(links: RoleLinks, pathname: string, hash: string): string | undefined {
  const id = hashId(hash);
  const city = pathname.match(/^\/destinations\/([^/]+)\/?$/)?.[1];
  if (city) {
    const name = safeDecode(city);
    return (id && links.item(id)) || (name ? links.city(citySlug(name)) : undefined);
  }
  return /^\/(hotels|food|experiences|shopping|transport)\/?$/.test(pathname) && id ? links.item(id) : undefined;
}
