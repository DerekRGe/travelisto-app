/**
 * Writes src/shared/doodles.svg: Travelisto's background, a loose collage of travel doodles (planes, bags, tickets, tents, boats…)
 * scattered at random angles and sizes, with a few dashed flight trails and stars between them. It is a one-colour tile (black on
 * nothing) that repeats without a seam: the portal and the sign-in pages use it as a mask, in the page's own ink, behind everything.
 * It names no place and belongs to no trip.
 *
 * The drawings are Lucide's (ISC licence, already a dependency), redrawn with a slight wobble so they read as hand-drawn.
 * Run `npx tsx scripts/portal-doodles.ts` after changing the list or the seed, and commit the SVG.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dirname, "..");
const ICONS_DIR = join(APP, "node_modules", "lucide-react", "dist", "esm", "icons");
const OUT = join(APP, "src", "shared", "doodles.svg");

const ICONS = [
  "plane", "luggage", "compass", "camera", "map-pin", "ticket", "tent", "mountain-snow", "tree-palm", "sailboat", "train-front",
  "bike", "globe", "binoculars", "map", "coffee", "sun", "umbrella", "backpack", "car-front", "ship", "cable-car", "glasses",
  "anchor", "caravan", "ice-cream-cone", "shell", "sunset", "footprints", "signpost", "book-open", "plane-takeoff",
];
const SIZE = 720; // the tile, in CSS px at 1×
const SEED = 20261205;

/** A small seeded random number generator (mulberry32), so the same seed draws the same collage. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Node = [string, Record<string, string | number>];

/** One Lucide icon's shapes, read from its built module (the data is a plain object literal). */
function iconNodes(name: string): Node[] {
  const src = readFileSync(join(ICONS_DIR, `${name}.mjs`), "utf8");
  const m = /const __iconData = (\{[\s\S]*?\n\});/.exec(src);
  if (!m) throw new Error(`no icon data in ${name}`);
  return (Function(`return ${m[1]}`)() as { node: Node[] }).node;
}

const attr = (a: Record<string, string | number>) =>
  Object.entries(a)
    .filter(([k]) => k !== "key")
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");
const shapes = (nodes: Node[]) => nodes.map(([tag, a]) => `<${tag} ${attr(a)}/>`).join("");

/** Distance between two points on a tile that wraps at its edges. */
function wrapDistance(ax: number, ay: number, bx: number, by: number) {
  const dx = Math.min(Math.abs(ax - bx), SIZE - Math.abs(ax - bx));
  const dy = Math.min(Math.abs(ay - by), SIZE - Math.abs(ay - by));
  return Math.hypot(dx, dy);
}

/** Every copy of something at (x, y) with radius r that the tile shows, including the ones across an edge. */
function copies(x: number, y: number, r: number): [number, number][] {
  const out: [number, number][] = [];
  for (const dx of [-SIZE, 0, SIZE])
    for (const dy of [-SIZE, 0, SIZE]) {
      const cx = x + dx;
      const cy = y + dy;
      if (cx + r > 0 && cx - r < SIZE && cy + r > 0 && cy - r < SIZE) out.push([cx, cy]);
    }
  return out;
}

function build(): string {
  const rnd = random(SEED);
  const placed: { x: number; y: number; r: number }[] = [];
  const parts: string[] = [];

  // Each icon once, then a second pass of some of them, each where it does not crowd another (gives a random, even scatter).
  const order = [...ICONS, ...ICONS.filter(() => rnd() < 0.35)];
  for (const name of order) {
    const scale = 1.35 + rnd() * 0.9; // 24 px drawings at 32 to 54 px
    const r = 12 * scale * 1.15;
    let spot: { x: number; y: number } | null = null;
    for (let tries = 0; tries < 400 && !spot; tries++) {
      const x = rnd() * SIZE;
      const y = rnd() * SIZE;
      if (placed.every((p) => wrapDistance(x, y, p.x, p.y) > p.r + r + 26)) spot = { x, y };
    }
    if (!spot) continue;
    placed.push({ ...spot, r });
    const angle = (rnd() - 0.5) * 56;
    const body = shapes(iconNodes(name));
    for (const [cx, cy] of copies(spot.x, spot.y, r))
      parts.push(`<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${angle.toFixed(1)}) scale(${scale.toFixed(2)}) translate(-12 -12)" stroke-width="${(1.6 / scale).toFixed(2)}">${body}</g>`);
  }

  // Between the drawings: a few dashed flight trails, little four-point stars and dots, where there is room.
  const extras: string[] = [];
  for (let i = 0; i < 40; i++) {
    const x = rnd() * SIZE;
    const y = rnd() * SIZE;
    if (!placed.every((p) => wrapDistance(x, y, p.x, p.y) > p.r + 20)) continue;
    const kind = rnd();
    const angle = (rnd() * 360).toFixed(0);
    const shape =
      kind < 0.3
        ? `<path d="M-26 6 C-12 -10 10 -10 26 4" stroke-dasharray="4 5" stroke-width="1.4"/>`
        : kind < 0.75
          ? `<path d="M0 -6 L1.4 -1.4 L6 0 L1.4 1.4 L0 6 L-1.4 1.4 L-6 0 L-1.4 -1.4 Z" stroke-width="1.2"/>`
          : `<circle r="1.6" fill="#000" stroke="none"/>`;
    for (const [cx, cy] of copies(x, y, 28)) extras.push(`<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${angle})">${shape}</g>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<!-- Travelisto's background doodles. Drawings from Lucide (https://lucide.dev), ISC licence, Copyright (c) Lucide Contributors. Generated by app/scripts/portal-doodles.ts: do not edit by hand. -->
<defs><filter id="wobble" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7"/><feDisplacementMap in="SourceGraphic" scale="2.2"/></filter></defs>
<g fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" filter="url(#wobble)">
${parts.join("\n")}
${extras.join("\n")}
</g>
</svg>
`;
}

writeFileSync(OUT, build());
console.log(`wrote ${OUT}`);
