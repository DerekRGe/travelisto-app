import clsx from "clsx";
import { Chip } from "@/components/ui/Chip";
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { t } from "@/i18n";
import { citySlug, type City } from "@/lib/items";

/**
 * City chips ("All" + one per city, in route order, English names), with optional counts.
 * Pair with useCityFilter(), which keeps the choice in ?city=.
 *
 *   const cf = useCityFilter(items, (x) => x.city);
 *   <CityFilter cities={cities} value={cf.city} onChange={cf.setCity} counts={cf.counts} />
 */
export function CityFilter({
  cities,
  value,
  onChange,
  counts,
  hideEmpty = true,
  className,
}: {
  cities: City[];
  value: string | null;
  onChange: (slug: string | null) => void;
  counts?: Record<string, number>;
  hideEmpty?: boolean;
  className?: string;
}) {
  const shown = cities.filter((c) => !hideEmpty || !counts || (counts[c.slug] ?? 0) > 0);
  const total = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined;
  return (
    <div className={clsx("scroll-x -mx-1 flex gap-1.5 px-1 py-1", className)} role="group" aria-label={t.explore.filterByCity}>
      <Chip pressed={value === null} onClick={() => onChange(null)} count={total}>
        {t.explore.allCitiesShort}
      </Chip>
      {shown.map((c) => (
        <Chip key={c.slug} pressed={value === c.slug} onClick={() => onChange(value === c.slug ? null : c.slug)} count={counts ? (counts[c.slug] ?? 0) : undefined}>
          {c.name_en}
        </Chip>
      ))}
    </div>
  );
}

export function useCityFilter<T>(items: T[], getCity: (x: T) => string | undefined, param = "city") {
  const [params, setParams] = useSearchParams();
  const city = params.get(param);
  // getCity is usually an inline accessor (new identity each render), so it is deliberately not a dependency
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    items.forEach((i) => {
      const s = citySlug(getCity(i));
      c[s] = (c[s] ?? 0) + 1;
    });
    return c;
  }, [items]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: inline getCity, as above
  const filtered = useMemo(() => (city ? items.filter((i) => citySlug(getCity(i)) === city) : items), [items, city]);
  const setCity = (slug: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (slug) n.set(param, slug);
        else n.delete(param);
        return n;
      },
      { replace: true, preventScrollReset: true },
    );
  return { city, setCity, counts, items: filtered };
}
