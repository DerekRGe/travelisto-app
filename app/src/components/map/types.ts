import type { ReactNode } from "react";
import type { ItemKind } from "@/lib/items";
import type { ItemStatus } from "@/shared/schema";
import type { PinIcon } from "./icons";

export type { PinIcon } from "./icons";

/** A pin. Coordinates are WGS-84 (as stored in data/*.csv). */
export interface MapPin {
  id: string;
  lat: number;
  lng: number;
  /** English name. Map labels and the pin card are English only; `labelLocal` goes to Directions (for a driver). */
  label: string;
  /**
   * The name on the map itself when `label` is long (lib/map-label.ts shortens it otherwise). `label` stays the pin
   * card's title and the pin's accessible name.
   */
  mapLabel?: string;
  labelLocal?: string;
  /** Kind line in the pin card (e.g. "Hotel · Northgate"). Filled from the item when `itemId` resolves. */
  sublabel?: string;
  /** Colour: CSS colour or var(--token). Defaults to the kind's colour. */
  color?: string;
  kind?: ItemKind;
  /** Shown inside the pin (route order, stop number). Without it the pin is a dot (or an icon). */
  number?: number | string;
  /** Icon inside the pin (used when there's no number). */
  icon?: PinIcon;
  /** "sm": a small faded context dot (no label, no drop animation). */
  size?: "sm" | "md";
  /** Internal route: the pin card's "See details" falls back to it when the map has no `onDetails`. */
  href?: string;
  muted?: boolean;
  /**
   * "outline": an option (not in the plan, or an optional or skipped stop), drawn as a ring in its colour on the card
   * colour; status shows by shape, never by hue (components/map/categories.ts). "me": where I am, not tappable.
   */
  look?: "outline" | "me";
  /** Label the pin on the map (default: numbered pins only). Labels never overlap: the map drops the ones that don't fit. */
  showLabel?: boolean;
  /**
   * Which labels the map keeps when there isn't room, lower first (default: the open pin 0, numbered stops 1 in
   * order, other labelled pins 2, options and skipped stops 3, small dots 4). A pin with one is named at every zoom.
   */
  labelPriority?: number;
  /** Data id to describe in the pin card (defaults to `id`). Any id from data/*.csv. */
  itemId?: string;
  /** The key number for the pin card (€/night, € pp, a date/time). Overrides the item's. */
  meta?: string;
  status?: ItemStatus;
  /** One or two lines of reason / notes for the pin card. */
  note?: string;
  address_local?: string;
}

export interface MapLine {
  id: string;
  /** [lng, lat] pairs. Use arc() from lib/geo for curved city-to-city legs. */
  coordinates: [number, number][];
  dashed?: boolean;
  color?: string;
  width?: number;
  /** 0–1 (default 1) */
  opacity?: number;
}

/**
 * Something moving along a line now (a flight under way): a small radial pulse travels slowly along `coordinates`, from the
 * first point to the last, and repeats; with reduced motion it doesn't travel. `at`: a quiet marker at the estimated
 * position, shown in either case. Drawn by the map itself (markers moved in an animation frame), never by React state.
 */
export interface MapPulse {
  id: string;
  /** [lng, lat] pairs, as the line it travels along. */
  coordinates: [number, number][];
  at?: [number, number];
}

/**
 * A controlled camera move. Whenever `key` changes the map frames `bounds`
 * (any in-flight move is interrupted). With `via`, it first frames `via`
 * (e.g. both cities) and then zooms into `bounds`. Reduced motion jumps.
 */
export interface MapCamera {
  key: string;
  /** [lng, lat] points to frame. */
  bounds: [number, number][];
  via?: [number, number][];
  maxZoom?: number;
  /** "fly" (default) curves out and in; "ease" is a straight glide for short hops. */
  mode?: "fly" | "ease";
  /** The zoom for a single point (default 13, capped by `maxZoom`). */
  zoom?: number;
}

export interface MapProps {
  pins?: MapPin[];
  lines?: MapLine[];
  /** Flights under way: see MapPulse. */
  pulses?: MapPulse[];
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  /**
   * The pin card's "See details" action (e.g. switch to the list and expand the
   * card). Without it, "See details" follows the pin's `href`.
   */
  onDetails?: (pin: MapPin) => void;
  /** Draw lines progressively in array order (respects reduced motion). */
  animateLines?: boolean;
  /** Total draw time in ms (default 2400). */
  drawDuration?: number;
  /** Height etc. Default "h-[340px] sm:h-[440px]". */
  className?: string;
  maxZoom?: number;
  /** Zoom used when flying to a pin selected from outside the map (default 14). */
  selectZoom?: number;
  padding?: number;
  ariaLabel?: string;
  /**
   * "cooperative" (default): the page keeps scrolling; ctrl/⌘ + wheel zooms and
   * two fingers pan. "full": a full-page map that takes every gesture.
   */
  gestures?: "cooperative" | "full";
  /** Controlled camera. When set, the map no longer auto-fits its pins. */
  camera?: MapCamera | null;
  /** Skip the rounded border frame (for edge-to-edge maps). */
  bare?: boolean;
  /** Show the Chinese name under the English one in the pin card (the Map page, for asking the way). */
  localNames?: boolean;
  /** Extra lines in the pin card under its status and price (e.g. distances). */
  cardInfo?: (pin: MapPin) => ReactNode;
  /** Extra buttons in the pin card, after Directions and See details (e.g. Add to this day). */
  cardActions?: (pin: MapPin) => ReactNode;
  /**
   * "all" (default): frame every pin. "local" (a day map): a pin far from the rest (a flight's other end, src/components/map/fit.ts)
   * isn't framed and shows as an edge indicator while it's off screen. Also applies the indicators under a controlled camera.
   */
  fit?: "all" | "local";
  /** false: hide the basemap's town and city names (a whole-trip map whose pins name every place). Default true. */
  basemapPlaces?: boolean;
}
