/**
 * The map on the road (post-trip review: "what's near me today"): one day's stops numbered as on the Day page, the
 * night's hotel, and where I am. Pure pieces, unit-tested (the map itself can't be rendered in tests); the live
 * location hook is components/map/useLiveLocation.ts.
 *
 *   const { pins, lines, unplotted } = dayScopeMap(stops, index, hotel);
 *   const near = toNext(me, nextPin);   // { line, km, minutesOnFoot }
 *   const stop = watchLocation(setHere, setError);   // later: stop()
 */
import { type DayMapStop, dayMap, type Unplotted } from "@/components/itinerary/dayPins";
import { CATEGORY } from "@/components/map/categories";
import type { MapLine, MapPin } from "@/components/map/types";
import { t } from "@/i18n";
import { distanceKm } from "./geo";
import type { IndexedItem } from "./items";

type HotelLike = { id: string; name_en: string; name_local?: string; lat?: number; lng?: number };

/** A day's pins and lines: its stops (numbered 1… as on the Day page) and the hotel; the stops it can't place in `unplotted`. */
export function dayScopeMap(
  stops: DayMapStop[],
  index: Map<string, IndexedItem>,
  hotel?: HotelLike,
  hotelHref?: string,
  /** The day shown: a car hire's stop is its pick-up on its first day, its return after (components/itinerary/dayPins.ts). */
  date?: string,
): { pins: MapPin[]; lines: MapLine[]; unplotted: Unplotted[] } {
  const extra: MapPin[] =
    hotel?.lat != null && hotel.lng != null
      ? [
          {
            id: hotel.id,
            lat: hotel.lat,
            lng: hotel.lng,
            label: hotel.name_en,
            labelLocal: hotel.name_local,
            sublabel: t.itinerary.day.overnight,
            kind: "hotel",
            icon: "hotel",
            color: CATEGORY.hotel.color,
            href: hotelHref,
            showLabel: true,
          },
        ]
      : [];
  return dayMap(stops, index, extra, { date });
}

export interface Here {
  lat: number;
  lng: number;
  /** Metres, from the Geolocation API. */
  accuracy?: number;
}

/** The "you are here" dot. Geolocation gives WGS-84, the same datum as our data and MapLibre: no conversion. */
export const herePin = (here: Here): MapPin => ({ id: "me", lat: here.lat, lng: here.lng, label: t.map.here.you, look: "me", showLabel: false });

/** Walking pace for the estimate (km/h, a city walk with crossings). */
const WALK_KMH = 4.5;

/** The straight line from me to a pin, its length and a walking time. */
export function toNext(here: Here, pin: Pick<MapPin, "lat" | "lng">): { line: MapLine; km: number; minutesOnFoot: number } {
  const km = distanceKm(here, pin);
  return {
    km,
    minutesOnFoot: Math.max(1, Math.round((km / WALK_KMH) * 60)),
    line: { id: "me-to-next", coordinates: [[here.lng, here.lat], [pin.lng, pin.lat]], dashed: true, color: "var(--me)", width: 2.5 },
  };
}

/** "350 m", "1.2 km", "14 km". */
export function fmtDistance(km: number): string {
  if (km < 1) return `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m`;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export type LocateError = "denied" | "unavailable" | "unsupported";

/**
 * Follows the position until the returned function is called (only ever started from a tap). A refused permission
 * stops it; "unavailable" (no fix yet, a timeout) keeps it going, since the next fix may come.
 */
export function watchLocation(onFix: (here: Here) => void, onError: (e: LocateError) => void): () => void {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    onError("unsupported");
    return () => {};
  }
  const geo = navigator.geolocation;
  let id: number | null = null;
  id = geo.watchPosition(
    (p) => onFix({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
    (e) => {
      const denied = e.code === e.PERMISSION_DENIED;
      onError(denied ? "denied" : "unavailable");
      if (denied && id != null) {
        geo.clearWatch(id);
        id = null;
      }
    },
    { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
  );
  return () => {
    if (id != null) geo.clearWatch(id);
    id = null;
  };
}
