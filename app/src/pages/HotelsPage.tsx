/**
 * /hotels: one base per stay, grouped in route order (the chosen hotel, then the options, the group's favourites first).
 * A city slept in twice, apart, is one group per stay ("Lisbon · night 1 · Tue 9 Feb", "… night 2 · Fri 12 Feb"),
 * each with its own dates for the search link, the price quotes and the nights (lib/hotel-stays.ts).
 */
import { useCallback, useMemo } from "react";
import { ExternalLink } from "lucide-react";
import type { Hotel } from "@/shared/schema";
import { t } from "@/i18n";
import { FeatureScaffold } from "@/components/FeatureScaffold";
import { QuickAddButton } from "@/components/explore/QuickAdd";
import { TrackedCollection } from "@/components/TrackedCollection";
import { ClampText } from "@/components/ClampText";
import { useContent } from "@/lib/content";
import { daysBetween, fmtDate } from "@/lib/dates";
import { useRoster } from "@/lib/roster";
import { prefilledHotelUrl, party, siteName, type Stay } from "@/lib/booking";
import { citySlug, useCities } from "@/lib/items";
import { hasOwnStay, hotelStays, stayIndexOf, stayPart, type HotelStay } from "@/lib/hotel-stays";
import { usePeople } from "@/lib/people";
import { parseEstimate } from "@/lib/quotes";
import { PriceBlock, QuoteMetric } from "@/components/quotes/PriceBlock";

/** "Where" chips for a price quote (the last one is "Other"). */
/** Saved in English; AddQuoteDialog shows each chip in the reader's language (t.money.sources). */
const HOTEL_SOURCES = ["Booking.com", "Airbnb", "Hotel direct", "Other"];

export default function HotelsPage() {
  const { data } = useContent();
  const people = usePeople();
  useRoster(); // the adult count in the links follows the roster
  const cities = useCities();
  const hotels = data?.hotels ?? [];
  // Each city's stays from the day files: never one span from the first arrival to the last departure.
  const staysOf = useMemo(() => new Map(cities.map((c) => [c.slug, hotelStays(c)])), [cities]);
  const stays = (h: Hotel): HotelStay[] => staysOf.get(citySlug(h.city)) ?? [];
  // The hotel's own dates, else the stay it is listed under (the city's first).
  const stayFor = (h: Hotel): Stay | undefined => {
    if (h.check_in && h.check_out) return { checkIn: h.check_in, checkOut: h.check_out };
    const s = stays(h)[stayIndexOf(stays(h), h)];
    return s && { checkIn: s.checkIn, checkOut: s.checkOut };
  };
  // A city with two stays or more: one group per stay; each option under the stay its own dates fall in.
  const split = useCallback(
    (slug: string) => {
      const list = staysOf.get(slug) ?? [];
      return list.length < 2 ? undefined : list.map((st, i) => ({ key: st.checkIn, part: stayPart(list, i)!, start: st.checkIn, has: (h: Hotel) => stayIndexOf(list, h) === i }));
    },
    [staysOf],
  );
  return (
    <FeatureScaffold group="hotels" phoneLede="hide" actions={<QuickAddButton collection="hotels" />} about={t.explore.hotels.lede}>
      <TrackedCollection
        items={hotels}
        kind="hotel"
        // Each stay's options: the group's favourites first (TrackedCollection, lib/voteRank.ts), then the file's order
        split={split}
        getCity={(h) => citySlug(h.city)}
        subtitle={(h) => h.area}
        metric={(h) => <QuoteMetric targetId={h.id} estimate={parseEstimate(h.est_local_night, "per_night")} basis="per_night" />}
        // One badge: "Top pick" on an option. (No heights warnings on hotels: those are for activities.)
        badge={(h) =>
          h.tag === "top-pick" && h.status !== "chosen" && <span className="rounded-full bg-highlight-soft px-2 py-0.5 text-xs font-semibold text-highlight">{t.explore.hotels.topPick}</span>
        }
        facts={(h) => [
          { label: t.explore.hotels.dates, value: h.check_in && `${fmtDate(h.check_in)} – ${fmtDate(h.check_out)}`, wide: true },
          { label: t.explore.hotels.room, value: h.room_type },
          { label: t.explore.hotels.sleeps, value: h.max_occ && `${h.max_occ}${h.occ_verified === "yes" ? t.explore.hotels.checked : ""}` },
          { label: t.explore.hotels.metro, value: h.metro, wide: true },
          { label: t.explore.hotels.beds, value: h.beds },
          { label: t.explore.hotels.style, value: h.category },
        ]}
        body={(h) => {
          const stay = stayFor(h);
          const priced = h.status !== "rejected" || people.quotesFor(h.id).length > 0;
          if (!priced && !h.pros && !h.cons) return null;
          const n = stay ? daysBetween(stay.checkIn, stay.checkOut) : 0;
          const list = stays(h);
          // No dates of its own in a city with more than one stay: say which stay it is listed and priced for.
          const undated = list.length > 1 && !hasOwnStay(list, h) ? stayPart(list, stayIndexOf(list, h)) : undefined;
          return (
            <div className="space-y-2">
              {undated && <p className="text-meta text-ink-3">{t.explore.hotels.undatedStay(undated)}</p>}
              {priced && (
                <PriceBlock
                  targetId={h.id}
                  itemName={h.name_en}
                  estimate={parseEstimate(h.est_local_night, "per_night")}
                  defaultBasis="per_night"
                  defaultUrl={prefilledHotelUrl(h.booking_url ?? h.source_url, stay) ?? h.booking_url ?? h.source_url}
                  sources={HOTEL_SOURCES}
                  context={stay ? t.explore.hotels.stayContext(`${fmtDate(stay.checkIn)} – ${fmtDate(stay.checkOut)}`, n, party().adults, party().rooms) : undefined}
                  action={<CheckPrice hotel={h} stay={stay} />}
                />
              )}
              {/* Pros and cons are research notes: two short lines each, the rest behind "More". */}
              {h.pros && <ProCon sign="+" text={h.pros} />}
              {h.cons && <ProCon sign="−" text={h.cons} />}
            </div>
          );
        }}
        emptyHint={t.explore.hotels.emptyHint}
      />
    </FeatureScaffold>
  );
}

/** "Check price on Trip.com · 8–11 Nov · 3 adults": opens the hotel page with the search pre-filled. Then "Add price" records what it said. */
function CheckPrice({ hotel, stay }: { hotel: Hotel; stay?: Stay }) {
  const isFamily = usePeople().isFamily;
  useRoster();
  const href = prefilledHotelUrl(hotel.booking_url ?? hotel.source_url, stay);
  if (!href || !stay || isFamily) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="btn btn-secondary btn-sm w-fit whitespace-normal py-1 text-left">
      {t.explore.hotels.checkPrice(siteName(href), `${fmtDate(stay.checkIn)} – ${fmtDate(stay.checkOut)}`, party().adults)}
      <ExternalLink size={14} aria-hidden />
    </a>
  );
}

function ProCon({ sign, text }: { sign: "+" | "−"; text: string }) {
  return (
    <div className="flex gap-2">
      <span className="w-3 shrink-0 font-semibold text-ink" aria-label={sign === "+" ? t.explore.hotels.good : t.explore.hotels.notSoGood}>
        {sign}
      </span>
      <ClampText className="min-w-0 flex-1">{text}</ClampText>
    </div>
  );
}
