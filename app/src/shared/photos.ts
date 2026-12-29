/**
 * Which itinerary stops get a photo. A photo shows what we're going to see, eat or do. Getting there
 * doesn't need one: flights, trains, transfers, taxis, drivers, airports, stations and hotel check-ins
 * are compact icon rows, and so is a stop with no item behind it ("Lunch near Wangfujing").
 * A brand or an airline can show its logo instead (showsImage, wantsLogo).
 * Shared by the Day page (src/pages/DayPage.tsx) and the photo tool (scripts/images.ts).
 *
 *   wantsPhoto({ kind: "transport", ref: "tr-bj-xa-hsr" }, { file: "transport" })   // false
 *   wantsPhoto({ kind: "sight", ref: "bj-mutianyu" }, { file: "experiences", kind: "sight" })   // true
 */
export interface PhotoStop {
  kind?: string;
  ref?: string;
}
export interface PhotoItem {
  /** Which data file the ref lives in. */
  file: "destinations" | "hotels" | "restaurants" | "shopping" | "experiences" | "transport" | "places";
  /** The row's own kind (experience: driver/tour…, place: airport/station…). */
  kind?: string;
}

const LOGISTICS_STOPS = new Set(["transport", "hotel"]);
const LOGISTICS_EXPERIENCES = new Set(["driver"]);
const LOGISTICS_PLACES = new Set(["airport", "station", "pickup", "hotel"]);

/** Getting-there stops that show their operator's logo in the icon tile: flights (the airline) and trains (the rail operator). */
const LOGO_TRANSPORT = new Set(["flight", "hsr", "train"]);
export function wantsLogo(stop: PhotoStop, item: PhotoItem | undefined): boolean {
  return !!stop.ref && item?.file === "transport" && !!item.kind && LOGO_TRANSPORT.has(item.kind);
}

/**
 * Whether a stop shows the image its item has. A photo only where wantsPhoto says. A logo (images.csv `kind: logo`) on
 * any stop with an item: it sits in the small icon tile, so it suits a flight as well as a store with no photo we may show.
 */
export function showsImage(stop: PhotoStop, item: PhotoItem | undefined, kind: "photo" | "logo" | undefined): boolean {
  return kind === "logo" ? !!stop.ref && !!item : wantsPhoto(stop, item);
}

export function wantsPhoto(stop: PhotoStop, item: PhotoItem | undefined): boolean {
  if (!stop.ref || !item) return false;
  if (stop.kind && LOGISTICS_STOPS.has(stop.kind)) return false;
  if (item.file === "transport" || item.file === "hotels") return false;
  if (item.file === "experiences" && item.kind && LOGISTICS_EXPERIENCES.has(item.kind)) return false;
  if (item.file === "places" && item.kind && LOGISTICS_PLACES.has(item.kind)) return false;
  return true;
}
