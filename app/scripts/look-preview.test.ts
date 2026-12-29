/**
 * The look preview command (roadmap 5.17): a look with its own art is drawn as real PNGs in light and dark, from the same shapes the app
 * draws; a look the schema would refuse is refused here too, with its reasons, and nothing is written.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRoles } from "../src/shared/theme";
import { NEUTRAL_THEME } from "../src/shared/theme-presets";
import { ownArtLook } from "../src/test/own-art-look";
import { lookPreview, lookPreviewCommand } from "./look-preview";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "look-preview-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
async function pixel(file: string, x: number, y: number): Promise<string> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return hex(data[i]!, data[i + 1]!, data[i + 2]!);
}

describe("look-preview", () => {
  it("draws the emblem, the drawing and the backdrop of a look with its own art, in light and dark, and the tile seams", async () => {
    const out = tmp();
    const r = await lookPreview(ownArtLook(), out);
    expect(r.ok).toBe(true);
    expect(readdirSync(out).sort()).toEqual(["backdrop-dark.png", "backdrop-light.png", "backdrop-seams.png", "emblem-dark.png", "emblem-light.png", "hero-dark.png", "hero-light.png"]);
    const meta = await sharp(path.join(out, "emblem-light.png")).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["png", 520, 300]);
    const light = resolveRoles(ownArtLook(), "light");
    // The page colour in a corner, the tile colour inside the logo's tile (at its top-left, clear of the mark).
    expect(await pixel(path.join(out, "emblem-light.png"), 2, 2)).toBe(light.paper);
    expect(await pixel(path.join(out, "emblem-light.png"), 60, 60)).toBe(light["accent-fill"]);
    expect(await pixel(path.join(out, "hero-dark.png"), 2, 2)).toBe(resolveRoles(ownArtLook(), "dark").paper);
  });

  it("draws a look with built-in art too, leaving out what it does not have", async () => {
    const out = tmp();
    const r = await lookPreview({ ...NEUTRAL_THEME, hero: "none", backdrop: "none" }, out);
    expect(r.ok).toBe(true);
    expect(readdirSync(out).sort()).toEqual(["backdrop-dark.png", "backdrop-light.png", "emblem-dark.png", "emblem-light.png"]);
    const built = tmp();
    expect((await lookPreview(NEUTRAL_THEME, built)).ok).toBe(true);
    expect(existsSync(path.join(built, "backdrop-seams.png"))).toBe(true);
  });

  it("refuses a look the schema refuses, says why, and writes nothing", async () => {
    const dir = tmp();
    const file = path.join(dir, "look.json");
    const bad = ownArtLook() as unknown as { art: { hero: { strokes: string[] } } };
    bad.art.hero.strokes[0] = 'M0 0"/><script>';
    writeFileSync(file, JSON.stringify(bad));
    const lines: string[] = [];
    const out = path.join(dir, "out");
    expect(await lookPreviewCommand([file, "--out", out], { out: (l) => lines.push(l) })).toBe(1);
    expect(lines.join("\n")).toMatch(/art\.hero\.strokes\.0: path data only/);
    expect(existsSync(out)).toBe(false);
  });
});

it("directs image artwork to the browser preview instead of silently drawing a blank", async () => {
  const theme = ownArtLook();
  theme.art!.backdrop = { size: [320, 320], paths: [], image: "a".repeat(64) };
  const r = await lookPreview(theme, tmp());
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("the preview of a raster without a browser should have been refused");
  expect(r.problems.join()).toContain("browser preview");
});
