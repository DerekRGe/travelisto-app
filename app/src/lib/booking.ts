import { t } from "@/i18n";
import { partySize } from "@/lib/roster";

/**
 * Booking-site deep links with the stay pre-filled (dates, 3 adults, 1 room),
 * so nobody has to re-enter the search on Trip.com or Booking.com.
 * Params checked 2026-10-01 (Trip.com: hotelId/checkIn/checkOut/adult/children/crn).
 */

/** Who the link is for, read when a link is built: the roster fills in after this module loads, so a value fixed at import would be stale. */
export const party = (): { adults: number; rooms: number } => ({ adults: partySize(), rooms: 1 });

export interface Stay {
  checkIn: string; // ISO date
  checkOut: string;
}

/**
 * Returns a pre-filled URL for a Trip.com / Ctrip or Booking.com hotel page,
 * or undefined when the link isn't one we know how to fill.
 */
export function prefilledHotelUrl(url: string | undefined, stay: Stay | undefined): string | undefined {
  if (!url || !stay || !/^https?:\/\//.test(url)) return undefined;
  const PARTY = party();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  const host = u.hostname;

  if (/(^|\.)trip\.com$/.test(host) || /(^|\.)ctrip\.com$/.test(host)) {
    // .../hotels/northgate-hotel-detail-5237880/ or ?hotelId=5237880
    const id = u.searchParams.get("hotelId") ?? u.pathname.match(/hotel-detail-(\d+)/)?.[1] ?? u.pathname.match(/\/(\d+)\.html/)?.[1];
    if (!id) return undefined;
    const tripHost = /(^|\.)trip\.com$/.test(host) ? host : "www.trip.com"; // Ctrip ids work on Trip.com
    const q = new URLSearchParams({
      hotelId: id,
      checkIn: stay.checkIn,
      checkOut: stay.checkOut,
      adult: String(PARTY.adults),
      children: "0",
      crn: String(PARTY.rooms),
    });
    return `https://${tripHost}/hotels/detail/?${q}`;
  }

  if (/(^|\.)booking\.com$/.test(host)) {
    const q = u.searchParams;
    q.set("checkin", stay.checkIn);
    q.set("checkout", stay.checkOut);
    q.set("group_adults", String(PARTY.adults));
    q.set("group_children", "0");
    q.set("no_rooms", String(PARTY.rooms));
    return u.toString();
  }

  return undefined;
}

/** Short label for the site a link opens, e.g. "Trip.com". */
export function siteName(url: string): string {
  if (/trip\.com|ctrip\.com/.test(url)) return "Trip.com";
  if (/booking\.com/.test(url)) return "Booking.com";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return t.money.theSite;
  }
}
