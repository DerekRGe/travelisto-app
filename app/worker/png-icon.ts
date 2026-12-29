/**
 * PNG home-screen icons, made in the Worker with no image library.
 *
 * Why PNG at all: iOS only uses a PNG `apple-touch-icon`, and Android's install flow prefers PNG icons at 192 and
 * 512 (Chrome does accept an SVG icon with sizes "any", but a PNG is what every install path is known to take). A
 * Worker cannot rasterise SVG without shipping a library, so the PNG is drawn directly: a tile in the trip's accent
 * colour with a ring and a dot in the colour printed on it. It carries no letters and no drawing (those need a font or
 * a path rasteriser); the SVG icon (worker/theme-delivery.ts) carries the seal. Phase 4's theme picker can replace this
 * with a PNG rendered in the browser from the full logo and stored in R2 (docs: roadmap 4.x), since a browser can draw
 * text and paths.
 *
 * Coverage is analytic (a signed distance per pixel, one sample), so edges are smooth and a 512 px icon costs a few
 * milliseconds. The compressed bytes are kept in the isolate per colour pair, so each is drawn once.
 */
import { parseHex } from "../src/shared/color";

export interface IconColours {
  /** The tile. */
  tile: string;
  /** The ring and dot printed on it. */
  glyph: string;
}
export type IconKind = "any" | "maskable";

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes.slice().buffer as ArrayBuffer]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const coverage = (signedDistance: number) => Math.min(1, Math.max(0, 0.5 - signedDistance));

/** Raw RGBA of the icon: `size` × `size`, straight (non-premultiplied) alpha. */
export function drawIcon(size: number, kind: IconKind, c: IconColours): Uint8Array {
  const tile = parseHex(c.tile);
  const glyph = parseHex(c.glyph);
  const px = new Uint8Array(size * size * 4);
  const half = size / 2;
  // A maskable icon is cropped to a circle (or worse) by the launcher: the tile fills it, and the mark stays inside the
  // central 80%. An "any" icon is a rounded square with clear corners.
  const radius = size * 0.22;
  const ringR = size * (kind === "maskable" ? 0.2 : 0.26);
  const ringW = size * 0.035;
  const dotR = size * 0.055;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - half;
      const dy = y + 0.5 - half;
      let tileCov = 1;
      if (kind === "any") {
        const qx = Math.abs(dx) - (half - radius);
        const qy = Math.abs(dy) - (half - radius);
        tileCov = coverage(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius);
      }
      const d = Math.hypot(dx, dy);
      const g = Math.max(coverage(Math.abs(d - ringR) - ringW / 2), coverage(d - dotR));
      const i = (y * size + x) * 4;
      px[i] = tile[0] + (glyph[0] - tile[0]) * g;
      px[i + 1] = tile[1] + (glyph[1] - tile[1]) * g;
      px[i + 2] = tile[2] + (glyph[2] - tile[2]) * g;
      px[i + 3] = Math.round(tileCov * 255);
    }
  }
  return px;
}

/** A complete PNG file. */
export async function encodePng(rgba: Uint8Array, size: number): Promise<Uint8Array> {
  const rows = new Uint8Array(size * (size * 4 + 1)); // each scanline starts with filter type 0 (none)
  for (let y = 0; y < size; y++) rows.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, size);
  dv.setUint32(4, size);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", await deflate(rows)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const made = new Map<string, Promise<Uint8Array>>();

/** The icon as PNG bytes, drawn once per size, kind and colour pair in this isolate. */
export function pngIcon(size: number, kind: IconKind, c: IconColours): Promise<Uint8Array> {
  const key = `${size}:${kind}:${c.tile}:${c.glyph}`;
  let p = made.get(key);
  if (!p) {
    if (made.size > 64) made.clear();
    p = encodePng(drawIcon(size, kind, c), size);
    made.set(key, p);
  }
  return p;
}
