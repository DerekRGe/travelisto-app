import { describe, expect, it } from "vitest";
import { boxAt, inside, intersects, placeLabels, type LabelRequest, type Rect } from "./label-placement";

const bounds: Rect = { x0: 0, y0: 0, x1: 400, y1: 300 };
const label = (id: string, x: number, y: number, o: Partial<LabelRequest> = {}): LabelRequest => ({ id, x, y, r: 6, sizes: [{ w: 80, h: 16 }], priority: 1, ...o });

/** Every visible box: inside the bounds and touching no other. */
function assertClean(out: ReturnType<typeof placeLabels>, b: Rect = bounds) {
  const boxes = out.filter((p) => p.visible).map((p) => p.box!);
  for (const box of boxes) expect(inside(box, b)).toBe(true);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(intersects(boxes[i], boxes[j])).toBe(false);
}

describe("placeLabels", () => {
  it("puts a lone label to the right of its pin, clear of the pin", () => {
    const [p] = placeLabels([label("a", 100, 100)], { bounds });
    expect(p).toMatchObject({ visible: true, anchor: "right", variant: 0 });
    expect(p.box!.x0).toBe(100 + 6 + 4);
    expect(p.box!.y0 + p.box!.y1).toBe(200); // centred on the pin vertically
  });

  it("moves labels apart instead of overlapping them", () => {
    // Two pins side by side: both want the right, the second must go elsewhere.
    const out = placeLabels([label("a", 100, 100), label("b", 150, 100)], { bounds });
    expect(out.every((p) => p.visible)).toBe(true);
    assertClean(out);
    expect(out[0].anchor).toBe("right");
    expect(out[1].anchor).not.toBe("left"); // left of b would cover a's label
  });

  it("keeps labels inside the map: a pin at the right edge is labelled on its left", () => {
    const [p] = placeLabels([label("a", 390, 150)], { bounds });
    expect(p.anchor).toBe("left");
    expect(inside(p.box!, bounds)).toBe(true);
  });

  it("a pin in a corner is labelled into the map", () => {
    const [p] = placeLabels([label("a", 396, 296)], { bounds });
    expect(p.visible).toBe(true);
    expect(inside(p.box!, bounds)).toBe(true);
  });

  it("never labels a point outside the bounds", () => {
    const [p] = placeLabels([label("a", 500, 100)], { bounds });
    expect(p.visible).toBe(false);
  });

  it("keeps clear of obstacles (zoom buttons, attribution) and other pins", () => {
    const controls: Rect = { x0: 110, y0: 80, x1: 200, y1: 120 };
    const [p] = placeLabels([label("a", 100, 100)], { bounds, obstacles: [controls], points: [{ id: "a", x: 100, y: 100, r: 6 }, { id: "b", x: 100, y: 75, r: 6 }] });
    expect(p.visible).toBe(true);
    expect(intersects(p.box!, controls)).toBe(false);
    expect(intersects(p.box!, { x0: 94, y0: 69, x1: 106, y1: 81 })).toBe(false);
    expect(p.anchor).toBe("left");
  });

  it("places by priority: the important label gets its first choice and the least important is dropped", () => {
    // Three pins in a row in a narrow strip: only room for two labels.
    const strip: Rect = { x0: 0, y0: 80, x1: 300, y1: 120 };
    const out = placeLabels(
      [label("low", 120, 100, { priority: 2 }), label("high", 20, 100, { priority: 0 }), label("mid", 220, 100, { priority: 1 })],
      { bounds: strip, points: [{ id: "low", x: 120, y: 100, r: 6 }, { id: "high", x: 20, y: 100, r: 6 }, { id: "mid", x: 220, y: 100, r: 6 }] },
    );
    const byId = Object.fromEntries(out.map((p) => [p.id, p]));
    expect(byId.high).toMatchObject({ visible: true, anchor: "right" });
    expect(byId.mid).toMatchObject({ visible: true, anchor: "left" });
    expect(byId.low.visible).toBe(false);
    assertClean(out, strip);
    // Output keeps the input order.
    expect(out.map((p) => p.id)).toEqual(["low", "high", "mid"]);
  });

  it("falls back to the shorter variant before dropping a label", () => {
    const tight: Rect = { x0: 0, y0: 0, x1: 120, y1: 40 };
    const [p] = placeLabels([label("a", 20, 20, { sizes: [{ w: 160, h: 30 }, { w: 60, h: 14 }] })], { bounds: tight });
    expect(p).toMatchObject({ visible: true, variant: 1 });
  });

  it("drops a label that can't sit right beside its pin: no leader lines, ever", () => {
    const pins = [
      { id: "a", x: 200, y: 150, r: 6 },
      // a ring of pins hugging "a"
      ...[-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ id: `n${dx}${dy}`, x: 200 + dx * 14, y: 150 + dy * 14, r: 6 }))).filter((p) => p.id !== "n00"),
    ];
    const [p] = placeLabels([label("a", 200, 150, { sizes: [{ w: 40, h: 12 }] })], { bounds, points: pins });
    expect(p).toEqual({ id: "a", visible: false, variant: -1 });
    // Wherever a label is placed, its box touches the gap just beyond its pin.
    const [q] = placeLabels([label("b", 100, 100)], { bounds });
    expect(Math.min(Math.abs(q.box!.x0 - 100), Math.abs(q.box!.x1 - 100))).toBe(10);
  });

  it("is deterministic", () => {
    const input = Array.from({ length: 30 }, (_, i) => label(`p${i}`, 40 + ((i * 53) % 320), 30 + ((i * 37) % 240), { priority: i % 3 }));
    const a = placeLabels(input, { bounds });
    const b = placeLabels(input, { bounds });
    expect(b).toEqual(a);
    expect(placeLabels([...input], { bounds })).toEqual(a);
  });

  it("a dense cluster keeps the most important labels and never overlaps", () => {
    // 25 pins within 40 px: far more labels than room.
    const input = Array.from({ length: 25 }, (_, i) => label(`c${i}`, 180 + (i % 5) * 10, 130 + Math.floor(i / 5) * 10, { priority: i, r: 4 }));
    const points = input.map((l) => ({ id: l.id, x: l.x, y: l.y, r: 4 }));
    const out = placeLabels(input, { bounds, points });
    assertClean(out);
    const shown = out.filter((p) => p.visible);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(25);
    expect(out[0].visible).toBe(true); // the top priority always fits in an empty map
    // No shown label covers any pin but its own.
    for (const p of shown) {
      const others = points.filter((q) => q.id !== p.id);
      expect(others).not.toHaveLength(0);
      for (const q of others) expect(intersects(p.box!, { x0: q.x - 4, y0: q.y - 4, x1: q.x + 4, y1: q.y + 4 })).toBe(false);
    }
  });

  it("boxAt puts each anchor on its side of the point", () => {
    expect(boxAt(0, 0, 10, 4, "top", 5)).toEqual({ x0: -5, y0: -9, x1: 5, y1: -5 });
    expect(boxAt(0, 0, 10, 4, "bottom", 5)).toEqual({ x0: -5, y0: 5, x1: 5, y1: 9 });
    expect(boxAt(0, 0, 10, 4, "left", 5)).toEqual({ x0: -15, y0: -2, x1: -5, y1: 2 });
    const tr = boxAt(0, 0, 10, 4, "top-right", 5);
    expect(tr.x0).toBeGreaterThan(0);
    expect(tr.y1).toBeLessThan(0);
  });
});
