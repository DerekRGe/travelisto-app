/** What the pin card says about a data item: kind + city, the key number, price, status, a short note and its booking link. */
import type { Experience, Hotel, Place, Restaurant, Shop, TransportLeg } from "@/shared/schema";
import { t } from "@/i18n";
import { prefilledHotelUrl, siteName } from "@/lib/booking";
import { fmtDate } from "@/lib/dates";
import { cityName, citySlug, cityStayDates, stayDates, type City, type IndexedItem } from "@/lib/items";
import { parseEstimate, type Estimate } from "@/lib/quotes";

export interface PinInfo {
  kindLabel?: string;
  city?: string;
  meta?: string;
  note?: string;
  address_local?: string;
  /** The repo estimate (the card shows a real quote instead when there is one). */
  estimate?: Estimate;
  /** Where to check the price or book: Trip.com pre-filled for hotels, else the item's own link. */
  link?: { href: string; label: string };
}

const join = (...xs: (string | false | undefined | null)[]) => xs.filter(Boolean).join(" · ");

function siteLink(url: string | undefined): PinInfo["link"] {
  if (!url || !/^https?:\/\//.test(url)) return undefined;
  return { href: url, label: t.map.openOn(siteName(url)) };
}

/** `prices: false` (family members): no Trip.com price check, just the item's own link. */
export function describeItem(i: IndexedItem, cities: City[], { prices = true }: { prices?: boolean } = {}): PinInfo {
  const city = i.kind === "destination" ? undefined : cityName(cities, i.city).en || undefined;
  const it = i.item;
  const reason = (it as { reason?: string }).reason;
  const notes = (it as { notes?: string }).notes;
  const address_local = (it as { address_local?: string }).address_local;
  switch (i.kind) {
    case "hotel": {
      const h = it as Hotel;
      const stay = h.check_in && h.check_out ? `${fmtDate(h.check_in)} – ${fmtDate(h.check_out)}` : undefined;
      // The hotel's own dates, else its city's stay on the route (same as the Hotels page)
      const c = cities.find((x) => x.slug === citySlug(h.city));
      const dates = h.check_in && h.check_out ? { checkIn: h.check_in, checkOut: h.check_out } : cityStayDates(c);
      const raw = h.booking_url ?? h.source_url;
      const pre = prices ? prefilledHotelUrl(raw, dates) : undefined;
      return {
        kindLabel: t.map.kind.hotel,
        city,
        meta: stay,
        note: reason ?? h.pros,
        address_local,
        estimate: parseEstimate(h.est_local_night, "per_night"),
        link: pre ? { href: pre, label: t.map.checkPriceOn(siteName(pre)) } : siteLink(raw),
      };
    }
    case "restaurant": {
      const r = it as Restaurant;
      return {
        kindLabel: r.cuisine ? t.map.kind.foodWith(r.cuisine) : t.map.kind.food,
        city,
        meta: join(r.date && fmtDate(r.date), r.meal),
        note: reason ?? notes,
        address_local,
        estimate: parseEstimate(r.price_local_pp, "per_person"),
        link: siteLink(r.url ?? r.source),
      };
    }
    case "experience": {
      const e = it as Experience;
      return {
        kindLabel: t.map.expKind[e.kind] ?? t.map.kind.experience,
        city,
        meta: join(e.date && fmtDate(e.date), e.start_time),
        note: reason ?? notes,
        address_local,
        estimate: parseEstimate(e.price_local_pp, "per_person"),
        link: siteLink(e.url ?? e.source),
      };
    }
    case "shop": {
      const s = it as Shop;
      return { kindLabel: t.map.kind.shopping, city, meta: join(s.what, s.hours), note: reason ?? notes, address_local, link: siteLink(s.url ?? s.source) };
    }
    case "transport": {
      const leg = it as TransportLeg;
      return { kindLabel: t.map.kind.transport, city, meta: join(fmtDate(leg.date), leg.depart_time), note: notes };
    }
    case "place": {
      const p = it as Place;
      // A private place's notes are triage's bookkeeping (who gave the address), not for travelers to read.
      return { kindLabel: t.map.placeKind[p.kind], city, note: p.private === "yes" ? undefined : notes, address_local };
    }
    case "destination": {
      const d = i.item as { summary?: string };
      // Dates and nights from the day files (src/shared/stays.ts), as every other surface shows them.
      const c = cities.find((x) => x.slug === i.id.replace(/^dest-/, ""));
      return {
        kindLabel: t.map.kind.city,
        meta: join(c && stayDates(c), c?.nights ? t.map.nights(c.nights) : undefined),
        note: reason ?? d.summary,
      };
    }
  }
  return { city };
}
