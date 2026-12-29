/**
 * Colour arithmetic for themes (src/shared/theme.ts): hex parsing, mixing, WCAG contrast. Pure and tiny, so the
 * Worker, the browser and the tests all use the same maths. Colours are `#rrggbb` everywhere; nothing here accepts
 * another notation, because a colour ends up inside a <style> block and an SVG.
 */
export type RGB = [number, number, number];

const HEX = /^#[0-9a-fA-F]{6}$/;
export const isHex = (s: unknown): s is string => typeof s === "string" && HEX.test(s);

export function parseHex(hex: string): RGB {
  if (!isHex(hex)) throw new Error(`Not a #rrggbb colour: ${String(hex).slice(0, 20)}`);
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

export function toHex([r, g, b]: RGB): string {
  const h = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** `t` of the way from `a` to `b` (0 = a, 1 = b), in sRGB, which is how a designer expects a tint to look. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [parseHex(a), parseHex(b)];
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
  const lin = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * `fg`, moved towards `toward` in small steps until it reaches `min` contrast against every colour in `against`.
 * Returns `fg` itself when it already does, and `toward` when nothing in between does.
 */
export function ensureContrast(fg: string, against: string[], min: number, toward: string): string {
  const ok = (c: string) => against.every((bg) => contrast(c, bg) >= min);
  if (ok(fg)) return fg;
  for (let i = 1; i <= 50; i++) {
    const c = mix(fg, toward, i / 50);
    if (ok(c)) return c;
  }
  return toward;
}

/** `rgb(r g b / a)` pieces of a colour, for shadows. */
export const rgbTriplet = (hex: string) => parseHex(hex).join(" ");
