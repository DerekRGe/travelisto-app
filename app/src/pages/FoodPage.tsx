import { FeatureScaffold } from "@/components/FeatureScaffold";
import { QuickAddButton } from "@/components/explore/QuickAdd";
import { TrackedCollection, type Facet } from "@/components/TrackedCollection";
import { Fish, Milk } from "lucide-react";
import { useMemo } from "react";
import { BookingNote, DayLink, dietFlags, DishChips, hasPrice, isUrgent, PriceMetric, TIER_FACETS, TierBadge, tierTile, UrgentChip, WarnChip } from "@/components/explore/chips";
import { DishesToTry } from "@/components/explore/DishesToTry";
import { MichelinLink, PhotosLink } from "@/components/explore/LookLinks";
import { useContent } from "@/lib/content";
import { useMoney } from "@/lib/currency";
import { fmtDate } from "@/lib/dates";
import { isBooked, isDecided } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { parseEstimate } from "@/lib/quotes";
import { PriceBlock } from "@/components/quotes/PriceBlock";
import type { Restaurant } from "@/shared/schema";
import { t } from "@/i18n";

/** "Where" chips for a price quote (the last one is "Other"). */
/** Saved in English; AddQuoteDialog shows each chip in the reader's language (t.money.sources). */
const FOOD_SOURCES = ["Restaurant direct", "OpenTable", "Google", "Other"];
/** Only places with a fixed price worth quoting: ones we book, or starred set menus. */
const quotable = (r: Restaurant) => r.status !== "rejected" && (r.needs_booking === "yes" || /^michelin-[123]$/.test(r.tier));

/**
 * Tier, in the filter sheet (?tier=): the Michelin stars count as one "Michelin stars" choice.
 * Only tiers some restaurant has (a country without Michelin or Black Pearl guides doesn't offer them).
 */
const facets = (restaurants: Restaurant[]): Facet<Restaurant>[] => [
  {
    param: "tier",
    label: t.explore.food.tier,
    options: TIER_FACETS.filter((f) => restaurants.some((r) => f.tiers.includes(r.tier))).map((f) => ({ id: f.id, label: f.label })),
    match: (r, id) => TIER_FACETS.find((f) => f.id === id)?.tiers.includes(r.tier) ?? false,
  },
];

const byDate = (a: { date?: string }, b: { date?: string }) => (a.date ?? "9999").localeCompare(b.date ?? "9999");

export default function FoodPage() {
  const { data } = useContent();
  const people = usePeople();
  const money = useMoney();
  const restaurants = data?.restaurants ?? [];
  const tierFacets = useMemo(() => facets(restaurants), [restaurants]);
  const priced = (r: Restaurant) => quotable(r) || people.quotesFor(r.id).length > 0;
  return (
    <FeatureScaffold group="food" phoneLede="hide" actions={<QuickAddButton collection="restaurants" />} about={t.explore.food.lede}>
      <TrackedCollection
        items={restaurants}
        kind="restaurant"
        facets={tierFacets}
        sort={(a, b) => byDate(a, b) || a.name_en.localeCompare(b.name_en)}
        icon={(r) => tierTile(r.tier)}
        subtitle={(r) => r.cuisine}
        // One number: the price (quote, else estimate); the date moves to line 2. No price: the date.
        metric={(r) =>
          hasPrice(r.price_local_pp) || people.latestQuote(r.id) ? <PriceMetric targetId={r.id} price={r.price_local_pp} /> : r.date && fmtDate(r.date)
        }
        when={(r) => (hasPrice(r.price_local_pp) || people.latestQuote(r.id)) && r.date && fmtDate(r.date)}
        // One badge: a diet warning, else an urgent booking, else the tier.
        badge={(r) => {
          const f = dietFlags(r.dietary_notes);
          if (f.seafood) return <WarnChip icon={<Fish size={12} aria-hidden />}>{t.explore.food.seafood}</WarnChip>;
          if (f.dairy) return <WarnChip icon={<Milk size={12} aria-hidden />}>{t.explore.food.dairyRisk}</WarnChip>;
          if (isDecided(r.status) && r.needs_booking === "yes" && isUrgent(r.book_by, { booked: isBooked(r.status) || people.bookingsFor(r.id).length > 0 }))
            return <UrgentChip bookBy={r.book_by!} />;
          return <TierBadge tier={r.tier} />;
        }}
        facts={(r) => [
          { label: t.explore.food.type, value: <TierBadge tier={r.tier} /> },
          { label: t.explore.food.perPerson, value: !priced(r) && money.text(r.price_local_pp) },
          { label: t.explore.food.planned, value: r.date && <DayLink date={r.date} meal={r.meal} /> },
          { label: t.explore.food.dishes, value: <DishChips dishes={r.dishes} />, wide: true },
        ]}
        actions={(r) => (
          <>
            {r.michelin_url && <MichelinLink href={r.michelin_url} />}
            <PhotosLink item={r} />
          </>
        )}
        body={(r) => {
          const f = dietFlags(r.dietary_notes);
          const diet = r.dietary_notes;
          const warn = f.seafood || f.dairy;
          return (
            <div className="space-y-2">
              {priced(r) && (
                <PriceBlock
                  targetId={r.id}
                  itemName={r.name_en}
                  estimate={parseEstimate(r.price_local_pp, "per_person")}
                  defaultBasis="per_person"
                  sources={FOOD_SOURCES}
                  context={[r.date && fmtDate(r.date), r.meal, t.explore.food.allOfUs].filter(Boolean).join(" · ")}
                />
              )}
              <BookingNote needsBooking={r.needs_booking} bookBy={r.book_by} booked={isBooked(r.status)} compact />
              {diet && (
                <p className={warn ? "rounded-lg px-3 py-2 text-ink-2" : "text-ink-3"} style={warn ? { background: "color-mix(in oklab, var(--caution) 13%, var(--card))" } : undefined}>
                  <span className="font-medium text-ink">{t.explore.food.diet}</span>
                  {diet}
                </p>
              )}
              {r.notes && <p>{r.notes}</p>}
            </div>
          );
        }}
        emptyHint={t.explore.food.emptyHint}
        beforeList={({ city, open }) => <DishesToTry restaurants={restaurants} city={city} onOpen={open} />}
      />
    </FeatureScaffold>
  );
}
