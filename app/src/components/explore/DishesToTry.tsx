import { ChevronRight, Croissant } from "lucide-react";
import { useMemo, useState } from "react";
import type { Restaurant } from "@/shared/schema";
import { t } from "@/i18n";
import { citySlug, groupByCity, statusBucket, useCities } from "@/lib/items";
import { Dialog } from "@/components/Dialog";
import { IconTile } from "@/components/IconTile";
import { parseDishes, splitDish } from "./chips";

/**
 * "Dishes to try": one slim row above the Food list that opens a sheet of every dish
 * (live restaurants only), grouped by city in route order. Follows the city filter.
 * Tapping a dish opens its restaurant's sheet. English only: the Chinese is in that sheet.
 *   <DishesToTry restaurants={restaurants} city={cf.city} onOpen={openSheet} />
 */
export function DishesToTry({ restaurants, city, onOpen }: { restaurants: Restaurant[]; city?: string | null; onOpen: (id: string) => void }) {
  const cities = useCities();
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => {
    const live = restaurants
      .filter((r) => r.status !== "rejected" && (!city || citySlug(r.city) === city))
      // Chosen places first, so a dish served at both points to the one we're going to.
      .sort((a, b) => (statusBucket(a.status) === "decided" ? 0 : 1) - (statusBucket(b.status) === "decided" ? 0 : 1));
    return groupByCity(live, cities)
      .map((g) => {
        const seen = new Map<string, { dish: string; r: Restaurant }>();
        for (const r of g.items)
          for (const d of parseDishes(r.dishes)) {
            const en = splitDish(d).en || d;
            if (!seen.has(en.toLowerCase())) seen.set(en.toLowerCase(), { dish: en, r });
          }
        return { slug: g.slug, name: g.city.en || t.explore.food.otherCity, dishes: [...seen.values()] };
      })
      .filter((g) => g.dishes.length);
  }, [restaurants, city, cities]);

  const total = groups.reduce((n, g) => n + g.dishes.length, 0);
  if (!total) return null;
  const summary = groups.length === 1 ? t.explore.food.dishesIn(total, groups[0]!.name) : t.explore.food.dishesAcross(total, groups.length);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="press card mt-3 mb-4 flex w-full items-center gap-3 py-2 pr-3 pl-2 text-left transition-[border-color] duration-(--motion-fast) hover:border-line-strong sm:mb-5"
      >
        <IconTile icon={Croissant} tone="clay" className="size-8! rounded-lg!" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-ink">{t.explore.food.dishesToTry}</span>
          <span className="text-ink-3"> · {summary}</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-ink-3" aria-hidden />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t.explore.food.dishesToTry}>
        <p className="mb-3 text-sm text-ink-3">{t.explore.food.dishesHint}</p>
        <div className="space-y-4">
          {groups.map((g) => (
            <section key={g.slug} aria-label={g.name}>
              <h3 className="subhead mb-1">
                {g.name} <span className="font-normal text-ink-3 tabular-nums">{g.dishes.length}</span>
              </h3>
              <ul className="divide-y divide-line">
                {g.dishes.map(({ dish, r }) => (
                  <li key={dish}>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpen(r.id);
                      }}
                      className="press -mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors duration-(--motion-fast) hover:bg-sunken"
                    >
                      <span className="min-w-0 flex-1 text-copy font-medium text-ink first-letter:uppercase">{dish}</span>
                      <span className="line-clamp-2 max-w-[45%] text-right text-sm text-ink-3 [overflow-wrap:anywhere]" title={r.name_en}>{r.name_en}</span>
                      <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Dialog>
    </>
  );
}
