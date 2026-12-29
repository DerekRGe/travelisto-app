/**
 * What a day map frames. A flight day's pins span two countries (Faraway Airport and the day in Lisbon):
 * fitting both shrinks the day to a corner and leaves its labels nowhere to go. So a day map frames the points near
 * the heart of the day (the median of its pins) and shows each far pin as an edge indicator ("← Faraway Airport")
 * that frames everything when tapped. Pure, unit-tested.
 */
import { distanceKm, type LngLat } from "@/lib/geo";

/** Farther than this from the heart of the day is "the far end of a flight". Domestic hops (Lisbon → Midhaven) stay in. */
export const FAR_KM = 1200;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Which of `anchors` (the pins) are far from the rest, and a test for any point (line vertices too). When there's no
 * clear heart (every pin far from the median, e.g. just the two ends of a flight) nothing is far.
 */
export function splitFar(anchors: readonly LngLat[], km = FAR_KM): { far: Set<number>; isFar: (p: LngLat) => boolean } {
  if (anchors.length < 2) return { far: new Set(), isFar: () => false };
  const c = { lng: median(anchors.map((p) => p[0])), lat: median(anchors.map((p) => p[1])) };
  const isFar = (p: LngLat) => distanceKm(c, { lng: p[0], lat: p[1] }) > km;
  const far = new Set(anchors.flatMap((p, i) => (isFar(p) ? [i] : [])));
  // The far end must be the odd one out: fewer than the pins near the heart.
  if (far.size === 0 || far.size >= anchors.length - far.size) return { far: new Set(), isFar: () => false };
  return { far, isFar };
}

/** The points to frame: all of them, or only the near ones when the day has a far end. */
export function nearPoints(anchors: readonly LngLat[], extra: readonly LngLat[] = [], km = FAR_KM): LngLat[] {
  const { isFar } = splitFar(anchors, km);
  return [...anchors, ...extra].filter((p) => !isFar(p));
}

/** Eight-way arrow pointing from the map's centre towards (dx, dy) in screen space (y down). */
export function edgeArrow(dx: number, dy: number): string {
  const a = (Math.atan2(dy, dx) * 180) / Math.PI; // 0 = east, 90 = south
  const arrows = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];
  return arrows[((Math.round(a / 45) % 8) + 8) % 8];
}

/**
 * Where an edge indicator for an off-screen point sits: where the ray from the centre to the point leaves the box
 * inset by `inset`, then clamped so a `w`×`h` chip stays inside. Returns the chip's top-left.
 */
export function edgeSpot(px: number, py: number, W: number, H: number, w: number, h: number, inset = 8): { x: number; y: number } {
  const cx = W / 2;
  const cy = H / 2;
  const dx = px - cx;
  const dy = py - cy;
  const hx = W / 2 - inset - w / 2;
  const hy = H / 2 - inset - h / 2;
  const s = Math.min(dx ? Math.abs(hx / dx) : Infinity, dy ? Math.abs(hy / dy) : Infinity);
  const x = cx + dx * s - w / 2;
  const y = cy + dy * s - h / 2;
  return { x: Math.min(Math.max(x, inset), W - inset - w), y: Math.min(Math.max(y, inset), H - inset - h) };
}
