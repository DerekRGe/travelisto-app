/**
 * Hotels per stay. A city slept in twice, apart (Lisbon on Tue 9 Feb and again on Fri 12 Feb, Porto in
 * between), needs a hotel for each stay: the Hotels page shows one group per stay ("Lisbon · night 1 · Tue 16
 * Feb", "Lisbon · night 2 · Fri 12 Feb"), each with its own dates for search links, price quotes and nights,
 * and a derived hotel ballot is per stay too. Never one span from the first arrival to the last departure.
 *
 * The stays come from the day files (src/shared/stays.ts, via buildCities). A hotel option belongs to the stay its
 * own check_in/check_out overlap; an option without dates (or with dates that fit no stay) goes with the city's first
 * stay, the same stay its quotes and the map's search link use (lib/quotes.ts, cityStayDates), and its sheet says so.
 *
 *   const stays = hotelStays(city);                  // [] for a city with no nights
 *   const i = stayIndexOf(stays, hotel);             // 0-based; -1 when the city has no stays
 *   stayPart(stays, 1)                               // "night 2 · Fri 12 Feb" (undefined for a city with one stay)
 */
import { t } from "@/i18n";
import { fmtDay, fmtRange } from "./dates";
import { cityStayDates, type City } from "./items";

export interface HotelStay {
  checkIn: string;
  checkOut: string;
  nights: number;
}

/** The city's stays in date order: each unbroken run of nights (the destination row's dates before there are day files). */
export function hotelStays(c: City | undefined): HotelStay[] {
  if (c?.stays?.length) return c.stays.map((s) => ({ checkIn: s.checkIn, checkOut: s.checkOut, nights: s.nights }));
  const one = cityStayDates(c);
  return one ? [{ ...one, nights: c?.nights ?? 0 }] : [];
}

/** The stay the option's own dates overlap (or start on), -1 for none or no dates. */
function ownStay(stays: HotelStay[], h: { check_in?: string; check_out?: string }): number {
  const inn = h.check_in;
  if (!inn) return -1;
  const out = h.check_out && h.check_out > inn ? h.check_out : inn;
  return stays.findIndex((s) => (inn < s.checkOut && out > s.checkIn) || inn === s.checkIn);
}

/** The stay a hotel option is for: the one its own dates overlap, else the first. -1 when there are no stays. */
export function stayIndexOf(stays: HotelStay[], h: { check_in?: string; check_out?: string }): number {
  if (!stays.length) return -1;
  return Math.max(0, ownStay(stays, h));
}

/** Whether the option's own dates place it in a stay (otherwise it was put with the first one). */
export const hasOwnStay = (stays: HotelStay[], h: { check_in?: string; check_out?: string }): boolean => ownStay(stays, h) >= 0;

/** "night 2 · Fri 12 Feb" (a one-night stay) or "stay 2 · 12–14 Feb", for a city with more than one stay. */
export function stayPart(stays: HotelStay[], i: number): string | undefined {
  const s = stays[i];
  if (!s || stays.length < 2) return undefined;
  return s.nights === 1 ? t.explore.hotels.nightN(i + 1, fmtDay(s.checkIn)) : t.explore.hotels.stayN(i + 1, fmtRange(s.checkIn, s.checkOut));
}
