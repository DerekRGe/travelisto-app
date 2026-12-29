import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { checkLookImage, LOOK_IMAGE_MAX_BYTES, LookImageId } from "./look-image";
import { backdropImage } from "./theme-art";
import { ThemeSchema, pageTheme } from "./theme";
import { ownArtLook } from "../test/own-art-look";

const id = "a".repeat(64);
const png = async (width = 32, channels: 3 | 4 = 4) => Uint8Array.from(await sharp({ create: { width, height: 32, channels, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());

describe("look image masks", () => {
  it("accepts a complete alpha PNG, refuses opaque, corrupted, truncated and oversized images", async () => {
    const good = await png();
    expect(checkLookImage(good)).toBeNull();
    expect(checkLookImage(await png(32, 3))).toBe("not_transparent");
    expect(checkLookImage(await png(2049))).toBe("wrong_size");
    expect(checkLookImage(good.slice(0, -12))).toBe("not_png");
    const corrupt = good.slice(); corrupt[corrupt.length - 5] ^= 1;
    expect(checkLookImage(corrupt)).toBe("not_png");
    expect(checkLookImage(new Uint8Array(LOOK_IMAGE_MAX_BYTES + 1))).toBe("too_large");
    expect(checkLookImage(new TextEncoder().encode("<svg onload='alert(1)'/>"))).toBe("not_png");
  });
  it("allows only an immutable image id, never an address or markup", () => {
    expect(LookImageId.safeParse(id).success).toBe(true);
    for (const value of ["https://evil.test/x.png", "../a", "data:image/svg+xml,x", `a"/><script>`, "a".repeat(65)]) expect(LookImageId.safeParse(value).success).toBe(false);
  });
  it("keeps uploaded artwork in the theme and page, retaining a vector emblem", () => {
    const theme = ownArtLook();
    theme.art!.hero = { ...theme.art!.hero!, strokes: [], image: id };
    theme.art!.backdrop = { size: [320, 320], paths: [], image: id };
    expect(ThemeSchema.parse(theme)).toEqual(theme);
    expect(pageTheme(theme).art?.image).toBe(id);
    expect(backdropImage(theme.art!.backdrop)).toBe(`url("/api/portal/look-images/${id}.png")`);
    delete theme.art!.hero.image;
    expect(ThemeSchema.safeParse(theme).success).toBe(false);
  });
});
