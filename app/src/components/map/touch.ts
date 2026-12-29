/**
 * How big a map mark is to a finger (S-F30, S-F31, T4). Every pin, dot and number on every map is drawn small, but the
 * element that receives the tap is at least TOUCH_PX square: on the Map page's MapLibre markers (the marker <button>
 * itself, `.map-marker` in index.css), and on the Home and follower route maps (the link or button around each number).
 * The number inside a pin is never under PIN_NUMBER_PX.
 *
 *   const el = markerElement();                       // MapView: a 44 px <button> with the pin centred in it
 *   <Link className={clsx(ROUTE_TARGET, …)} style={{ left: x, top: y }}>  // a route map's numbered place
 *     <span className={ROUTE_NUMBER}>{n}</span>
 *   </Link>
 */

/** The smallest touch area of a map mark, in px (DESIGN.md → Layout → Touch). */
export const TOUCH_PX = 44;
/** The smallest number drawn on a pin, in px (DESIGN.md → Typography: nothing under 12 px). */
export const PIN_NUMBER_PX = 12;
/** The visible disc of a route map's numbered place, in px. */
export const ROUTE_PIN_PX = 24;

/**
 * A route map's tap target: a 44 px square centred on its point (left/top set inline), the mark drawn in the middle. In px, not
 * rem, at any text size: the label placement measures the marks in px (HIT, ROUTE_PIN_PX), as the Map page's pins are
 * (roadmap D.18).
 */
export const ROUTE_TARGET = "absolute grid size-[44px] -translate-1/2 place-items-center rounded-full";
/** A route map's numbered disc: 24 px, a 12 px number (position it yourself: relative or absolute). */
export const ROUTE_NUMBER =
  "grid size-[24px] place-items-center rounded-full border-2 border-paper bg-accent text-[12px] leading-none font-bold text-on-accent shadow-card tabular-nums";

/** The MapLibre marker element: a 44 px button that takes the tap, with the pin drawn centred inside it. */
export function markerElement(): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "map-marker";
  return el;
}
