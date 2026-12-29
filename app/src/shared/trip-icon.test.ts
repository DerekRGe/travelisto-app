import { describe, expect, it } from "vitest";
import { checkIconPng, pngDimensions, TripIconSchema } from "./trip-icon";

/** The first 33 bytes of a PNG: the signature and an IHDR chunk of `w` by `h` (the CRC is not read). */
function pngHead(w: number, h: number, chunk = "IHDR"): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(b.buffer);
  v.setUint32(8, 13);
  b.set([...chunk].map((c) => c.charCodeAt(0)), 12);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
}

describe("the icon PNG check (roadmap 5.13)", () => {
  it("reads the width and height from the header", () => {
    expect(pngDimensions(pngHead(512, 512))).toEqual({ width: 512, height: 512 });
    expect(pngDimensions(pngHead(640, 480))).toEqual({ width: 640, height: 480 });
  });
  it("is not a PNG without the signature, without IHDR first, or when too short", () => {
    const jpeg = pngHead(512, 512);
    jpeg.set([0xff, 0xd8, 0xff]);
    expect(pngDimensions(jpeg)).toBeNull();
    expect(pngDimensions(pngHead(512, 512, "IDAT"))).toBeNull();
    expect(pngDimensions(pngHead(512, 512).slice(0, 20))).toBeNull();
    expect(checkIconPng(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), 192)).toBe("not_png");
  });
  it("takes each size only at exactly its square size, and under its cap", () => {
    expect(checkIconPng(pngHead(512, 512), 512)).toBeNull();
    expect(checkIconPng(pngHead(192, 192), 192)).toBeNull();
    expect(checkIconPng(pngHead(180, 180), 180)).toBeNull();
    expect(checkIconPng(pngHead(192, 192), 512)).toBe("wrong_size");
    expect(checkIconPng(pngHead(512, 511), 512)).toBe("wrong_size");
    const big = new Uint8Array(256 * 1024 + 1);
    big.set(pngHead(180, 180));
    expect(checkIconPng(big, 180)).toBe("too_large");
  });
  it("the trip's pointer: a 12-hex id, a known source, nothing else", () => {
    const ok = { id: "0123456789ab", source: "generated", at: "2026-11-30T00:00:00.000Z", by: null };
    expect(TripIconSchema.parse(ok)).toEqual(ok);
    expect(TripIconSchema.safeParse({ ...ok, id: "../x" }).success).toBe(false);
    expect(TripIconSchema.safeParse({ ...ok, source: "drawn" }).success).toBe(false);
    expect(TripIconSchema.safeParse({ ...ok, prompt: "x" }).success).toBe(false);
  });
});
