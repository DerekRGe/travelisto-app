/**
 * Live location for the Map page: off until the traveler taps, then follows them (watchPosition) while the page is
 * open and in view. It stops when the component unmounts and pauses while the page is hidden (a locked phone, another
 * app), picking up again when it's back. Nothing is stored or sent anywhere.
 *
 *   const loc = useLiveLocation();
 *   loc.start(); loc.stop();
 *   loc.here     // { lat, lng, accuracy } once there's a fix
 *   loc.error    // "denied" | "unavailable" | "unsupported"
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { type Here, type LocateError, watchLocation } from "@/lib/map-today";

export interface LiveLocation {
  on: boolean;
  here: Here | null;
  error: LocateError | null;
  start: () => void;
  stop: () => void;
}

export function useLiveLocation(): LiveLocation {
  const [on, setOn] = useState(false);
  const [here, setHere] = useState<Here | null>(null);
  const [error, setError] = useState<LocateError | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const halt = useCallback(() => {
    stopRef.current?.();
    stopRef.current = null;
  }, []);

  // Watching while on and visible; the effect's cleanup stops it on unmount and when `on` goes false.
  useEffect(() => {
    if (!on) return;
    const begin = () => {
      if (stopRef.current) return;
      stopRef.current = watchLocation(
        (h) => {
          setHere(h);
          setError(null);
        },
        (e) => {
          setError(e);
          if (e !== "unavailable") setOn(false);
        },
      );
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? halt() : begin());
    if (document.visibilityState !== "hidden") begin();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      halt();
    };
  }, [on, halt]);

  const start = useCallback(() => {
    setError(null);
    setOn(true);
  }, []);
  const stop = useCallback(() => {
    setOn(false);
    setHere(null);
    setError(null);
  }, []);

  return { on, here, error, start, stop };
}
