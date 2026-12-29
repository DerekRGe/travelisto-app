/**
 * Map label placement: one implementation for every map that draws its own labels (MapView's pins, the Home route
 * hero, the family journey map). Pure and deterministic: screen-space rectangles in, chosen positions out.
 *
 *   const placed = placeLabels(
 *     [{ id: "chc", x: 412, y: 300, r: 13, sizes: [{ w: 120, h: 40 }, { w: 84, h: 18 }], priority: 0 }],
 *     { bounds: { x0: 8, y0: 8, x1: 792, y1: 492 }, obstacles: [zoomButtons, attribution], points: everyPin },
 *   );
 *
 * The rules (the classic cartographic greedy placement, highest priority first):
 *   - Each label tries positions around its point in order: right, left, above, below, then the four diagonals
 *     (or its own `anchors` order), a small `gap` off the pin's edge.
 *   - A position is free when its box lies wholly inside `bounds` and touches no label already placed, no
 *     `obstacles` box (map controls, the attribution, a text block) and no other pin (`points`).
 *   - No free position next to the pin: the next, shorter variant of the label (`sizes[1]`: e.g. the name without
 *     its dates).
 *   - Still none: the label is dropped (`visible: false`). Its pin stays, with its name on hover/tap and in its
 *     aria-label. A point outside `bounds` is never labelled. There are no leader lines: a label always sits right
 *     beside its own point, or isn't drawn.
 *   - Order: `priority` ascending (0 is the most important), then the order given. The same input always gives the
 *     same output: there is no randomness and no memory of the previous placement.
 */

export type Anchor = "right" | "left" | "top" | "bottom" | "top-right" | "bottom-right" | "top-left" | "bottom-left";

/** Screen-space box: x0,y0 top-left, x1,y1 bottom-right (container pixels). */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LabelSize {
  w: number;
  h: number;
}

export interface LabelRequest {
  id: string;
  /** The point (pin centre) in container pixels. */
  x: number;
  y: number;
  /** The pin's radius: labels start `gap` px beyond it. */
  r?: number;
  /** The label's variants, fullest first (e.g. name + dates, then name only). At least one. */
  sizes: readonly LabelSize[];
  /** Lower is placed first (and kept when space runs out). */
  priority: number;
  /** Positions to try, in order (default DEFAULT_ANCHORS). */
  anchors?: readonly Anchor[];
}

export interface LabelPlacement {
  id: string;
  visible: boolean;
  /** Index into `sizes` of the variant placed (-1 when dropped). */
  variant: number;
  anchor?: Anchor;
  /** The label's box in container pixels. */
  box?: Rect;
}

export interface PlaceOptions {
  /** The area labels must stay inside: the map's box minus any padding. */
  bounds: Rect;
  /** Boxes no label may touch: map controls, the attribution, an overlaid text block, edge indicators. */
  obstacles?: readonly Rect[];
  /** Every pin on the map, labelled or not (a label never covers a pin). `id` lets a label ignore its own pin. */
  points?: readonly { id?: string; x: number; y: number; r: number }[];
  /** Space between the pin's edge and its label (default 4). */
  gap?: number;
  /** Clear space kept between two labels (default 2). */
  spacing?: number;
}

export const DEFAULT_ANCHORS: readonly Anchor[] = ["right", "left", "top", "bottom", "top-right", "bottom-right", "top-left", "bottom-left"];

const DIAG = Math.SQRT1_2;

export const intersects = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
export const inside = (a: Rect, b: Rect) => a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1;
const grow = (r: Rect, d: number): Rect => ({ x0: r.x0 - d, y0: r.y0 - d, x1: r.x1 + d, y1: r.y1 + d });

/** The box of a `w`×`h` label at `anchor`, `d` px from the point. */
export function boxAt(x: number, y: number, w: number, h: number, anchor: Anchor, d: number): Rect {
  const dd = d * DIAG;
  switch (anchor) {
    case "right":
      return { x0: x + d, y0: y - h / 2, x1: x + d + w, y1: y + h / 2 };
    case "left":
      return { x0: x - d - w, y0: y - h / 2, x1: x - d, y1: y + h / 2 };
    case "top":
      return { x0: x - w / 2, y0: y - d - h, x1: x + w / 2, y1: y - d };
    case "bottom":
      return { x0: x - w / 2, y0: y + d, x1: x + w / 2, y1: y + d + h };
    case "top-right":
      return { x0: x + dd, y0: y - dd - h, x1: x + dd + w, y1: y - dd };
    case "bottom-right":
      return { x0: x + dd, y0: y + dd, x1: x + dd + w, y1: y + dd + h };
    case "top-left":
      return { x0: x - dd - w, y0: y - dd - h, x1: x - dd, y1: y - dd };
    case "bottom-left":
      return { x0: x - dd - w, y0: y + dd, x1: x - dd, y1: y + dd + h };
  }
}

export function placeLabels(labels: readonly LabelRequest[], opts: PlaceOptions): LabelPlacement[] {
  const { bounds, obstacles = [], points = [], gap = 4, spacing = 2 } = opts;
  const order = labels.map((_, i) => i).sort((a, b) => labels[a].priority - labels[b].priority || a - b);
  const placed: Rect[] = [];
  const out: LabelPlacement[] = new Array(labels.length);
  const pinBoxes = points.map((p) => ({ id: p.id, x: p.x, y: p.y, box: { x0: p.x - p.r, y0: p.y - p.r, x1: p.x + p.r, y1: p.y + p.r } }));
  /** A label's own pin: the same id, or (without ids) the same point. */
  const own = (p: (typeof pinBoxes)[number], l: LabelRequest) => (p.id !== undefined ? p.id === l.id : p.x === l.x && p.y === l.y);

  for (const i of order) {
    const l = labels[i];
    const r = l.r ?? 0;
    const onMap = l.x >= bounds.x0 && l.x <= bounds.x1 && l.y >= bounds.y0 && l.y <= bounds.y1;
    let found: LabelPlacement | undefined;
    if (onMap) {
      const free = (b: Rect) =>
        inside(b, bounds) &&
        !placed.some((p) => intersects(grow(p, spacing), b)) &&
        !obstacles.some((o) => intersects(o, b)) &&
        !pinBoxes.some((p) => !own(p, l) && intersects(p.box, b));
      search: for (let v = 0; v < l.sizes.length; v++) {
        const { w, h } = l.sizes[v];
        for (const anchor of l.anchors ?? DEFAULT_ANCHORS) {
          const box = boxAt(l.x, l.y, w, h, anchor, r + gap);
          if (!free(box)) continue;
          found = { id: l.id, visible: true, variant: v, anchor, box };
          break search;
        }
      }
    }
    if (found?.box) placed.push(found.box);
    out[i] = found ?? { id: l.id, visible: false, variant: -1 };
  }
  return out;
}
