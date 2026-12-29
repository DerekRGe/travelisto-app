/**
 * The basemap behind the Home hero: a static, non-interactive MapLibre map
 * (no scroll, drag or zoom capture) at a camera computed by RouteHeroMap.
 * Same OpenFreeMap styles as the main map (components/map/MapView), with all
 * labels removed so only our city markers read. Lazy-loaded; the hero shows a
 * gradient + SVG route until this is ready (or forever if tiles can't load).
 */
import { Map as MLMap, setWorkerUrl, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useEffect, useRef } from "react";

setWorkerUrl(workerUrl);

const STYLE_URL = { light: "https://tiles.openfreemap.org/styles/positron", dark: "https://tiles.openfreemap.org/styles/dark" };
const cache = new Map<string, Promise<StyleSpecification>>();

/** The style without symbol layers (no place labels, no glyph downloads). */
function quietStyle(url: string): Promise<StyleSpecification> {
  if (!cache.has(url))
    cache.set(
      url,
      fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error(`style ${r.status}`);
          return r.json() as Promise<StyleSpecification>;
        })
        .then((s) => ({ ...s, layers: s.layers.filter((l) => l.type !== "symbol") }))
        .catch((e) => {
          cache.delete(url);
          throw e;
        }),
    );
  return cache.get(url)!;
}

export interface HeroTilesProps {
  theme: "light" | "dark";
  center: [number, number];
  zoom: number;
  onReady: () => void;
  onFail: () => void;
  /** Accepted for parity with the shared map code; Portugal always repeats the world sideways (see below). */
  worldCopies?: boolean;
}

export default function HeroTiles({ theme, center, zoom, onReady, onFail }: HeroTilesProps) {
  const ref = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const cb = useRef({ onReady, onFail });
  cb.current = { onReady, onFail };
  const cam = useRef({ center, zoom });
  cam.current = { center, zoom };

  useEffect(() => {
    let cancelled = false;
    let m: MLMap | null = null;
    quietStyle(STYLE_URL[theme])
      .then((style) => {
        if (cancelled || !ref.current) return;
        m = new MLMap({
          container: ref.current,
          style: structuredClone(style),
          center: cam.current.center,
          zoom: cam.current.zoom,
          interactive: false,
          attributionControl: false,
          fadeDuration: 0,
          // Keep world copies on: without them MapLibre shifts the camera to keep the 180° meridian off
          // screen, so near it (Portugal, Fiji) the tiles slide out from under our SVG markers.
          renderWorldCopies: true,
        });
        m.once("load", () => !cancelled && cb.current.onReady());
        if (import.meta.env.DEV) (ref.current as HTMLElement & { __map?: MLMap }).__map = m;
        map.current = m;
      })
      .catch(() => !cancelled && cb.current.onFail());
    return () => {
      cancelled = true;
      m?.remove();
      map.current = null;
    };
  }, [theme]);

  // Follow the camera when the hero resizes.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.resize();
    m.jumpTo({ center, zoom });
  }, [center, zoom]);

  // h-full/w-full: maplibre-gl.css makes the container position: relative
  return <div ref={ref} className="hero-tiles-canvas h-full w-full" aria-hidden />;
}
