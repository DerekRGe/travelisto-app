/**
 * A trip card's mark (roadmap 5.17): the trip's own emblem when its look has one, drawn only from shapes the card checks again; a mark
 * that would not pass the check is the plain ring, and a built-in drawing is drawn as before.
 */
import { describe, expect, it } from "vitest";
import { logoSvg } from "@/shared/brand-art";
import type { PortalLook, PortalLookMode } from "@/shared/portal";
import { OWN_HERO, OWN_MARK_HILL } from "@/test/own-art-look";
import { mark } from "./TripCard";

const MODE: PortalLookMode = { tile: "#a94e27", glyph: "#ffffff", paper: "#f7f2ea", ink: "#221c17", accent: "#a94e27" };
const look = (over: Partial<PortalLook>): PortalLook => ({ hero: "none", light: MODE, dark: MODE, ...over });
const ring = logoSvg({ glyph: MODE.glyph, tile: MODE.tile, size: 44 });

describe("a trip card's mark", () => {
  it("draws the look's own emblem", () => {
    const svg = mark(look({ hero: "own", mark: OWN_HERO.mark }), MODE);
    expect(svg).toBe(logoSvg({ hero: "own", own: OWN_HERO, glyph: MODE.glyph, tile: MODE.tile, size: 44 }));
    expect(svg).toContain(`d="${OWN_MARK_HILL}"`);
  });

  it("draws the plain ring for an own mark that does not pass the check, or none at all", () => {
    expect(mark(look({ hero: "own", mark: [{ d: 'M0 0"/><script>', paint: "glyph-fill" }] }), MODE)).toBe(ring);
    expect(mark(look({ hero: "own" }), MODE)).toBe(ring);
  });

  it("draws a built-in drawing and seal letters as before", () => {
    expect(mark(look({ hero: "ridge" }), MODE)).toBe(logoSvg({ hero: "ridge", glyph: MODE.glyph, tile: MODE.tile, size: 44 }));
    expect(mark(look({ hero: "own", mark: OWN_HERO.mark, seal: "AB" }), MODE)).toContain(">AB</text>");
  });
});
