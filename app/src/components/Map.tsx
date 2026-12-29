import clsx from "clsx";
import { lazy, Suspense, useEffect } from "react";
import { track } from "@/lib/track";
import type { MapProps } from "./map/types";

export type { MapCamera, MapLine, MapPin, MapProps, MapPulse } from "./map/types";

const MapView = lazy(() => import("./map/MapView"));

/**
 * MapLibre + OpenFreeMap map, lazy-loaded (maplibre only downloads on pages that render one).
 *
 *   <TripMap
 *     pins={[{ id: "bj-peking-yard", lat, lng, label: "Peking Yard", kind: "hotel", icon: "hotel", href: "/hotels#bj-peking-yard" }]}
 *     lines={[{ id: "leg1", coordinates: arc([116.4, 39.9], [108.9, 34.3]) }]}
 *     selectedId={selected} onSelect={setSelected}
 *     onDetails={(pin) => focusInList(pin.id)}   // the pin card's "See details" (default: follow pin.href)
 *     camera={{ key: day, bounds: stops, via: bothCities }}   // optional controlled camera
 *     gestures="full"                            // full-page maps only; inline maps are cooperative
 *     className="h-72"
 *   />
 *
 * Labels are English and collision-free (the ones that don't fit are dropped).
 * Clicking a pin opens a card (a popup on sm+, a bottom card on phones) with the
 * item's details from the data files (`itemId`, default the pin id), Directions
 * and See details. Follows the theme.
 */
export function TripMap(props: MapProps) {
  useEffect(() => track("map.open"), []);
  return (
    <Suspense fallback={<MapSkeleton className={props.className} bare={props.bare} />}>
      <MapView {...props} />
    </Suspense>
  );
}

export function MapSkeleton({ className, bare }: { className?: string; bare?: boolean }) {
  return <div className={clsx("skeleton w-full", !bare && "rounded-2xl", className ?? "h-[340px] sm:h-[440px]")} aria-hidden />;
}
