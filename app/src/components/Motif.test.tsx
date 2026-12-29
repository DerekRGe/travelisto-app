// @vitest-environment jsdom
/**
 * The app's drawing and logo read the page's data block (roadmap 5.17): a page served a look with its own drawing draws those shapes; a
 * data block whose art fails the check leaves the neutral look, so nothing unchecked is drawn.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { installPageTheme, setPageIcon } from "@/lib/trip-theme";
import { pageTheme } from "@/shared/theme";
import { ownArtLook, OWN_HERO, OWN_MARK_HILL } from "@/test/own-art-look";
import { BrandMark, HeroArt } from "./Motif";

const block = (json: string) => ({ getElementById: () => ({ textContent: json }) }) as unknown as Pick<Document, "getElementById">;

afterEach(() => {
  cleanup();
  installPageTheme(block(""));
});

describe("the page's own drawing and logo", () => {
  it("draw the look's own shapes from the data block", () => {
    installPageTheme(block(JSON.stringify(pageTheme(ownArtLook()))));
    const { container } = render(
      <>
        <HeroArt />
        <BrandMark />
      </>,
    );
    for (const d of OWN_HERO.strokes) expect(container.querySelector(`svg[viewBox="0 0 160 72"] path[d="${d}"]`), d).not.toBeNull();
    expect(container.querySelectorAll(`svg[viewBox="0 0 160 72"] circle`)).toHaveLength(OWN_HERO.dots?.length ?? 0);
    expect(container.querySelector(`svg[viewBox="0 0 64 64"] path[d="${OWN_MARK_HILL}"]`)).not.toBeNull();
  });

  it("the logo is the trip's own icon when it has one (issue 67), follows a change at once, and a look shown on its own keeps its mark", () => {
    installPageTheme(block(JSON.stringify({ ...pageTheme(ownArtLook()), icon: "abc123.0123456789ab" })));
    const { container } = render(<BrandMark size={32} />);
    expect(container.querySelector("img[data-brand-icon]")?.getAttribute("src")).toBe("/icons/icon-192.png?v=abc123.0123456789ab");
    expect(container.querySelector("svg")).toBeNull();
    act(() => setPageIcon("fedcba987654"));
    expect(container.querySelector("img[data-brand-icon]")?.getAttribute("src")).toBe("/icons/icon-192.png?v=fedcba987654");
    act(() => setPageIcon(null));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(`svg[viewBox="0 0 64 64"] path[d="${OWN_MARK_HILL}"]`)).not.toBeNull();
    // The picker's preview of another look: that look's mark, never this trip's icon.
    act(() => setPageIcon("fedcba987654"));
    cleanup();
    const other = render(<BrandMark look={{ seal: "QQ", hero: "none" }} />);
    expect(other.container.querySelector("img")).toBeNull();
    expect(other.container.textContent).toBe("QQ");
  });

  it("shows the theme mark when the trip icon fails and tries the next icon version", () => {
    installPageTheme(block(JSON.stringify({ ...pageTheme(ownArtLook()), icon: "abc123.0123456789ab" })));
    const { container } = render(<BrandMark />);
    fireEvent.error(screen.getByAltText(""));
    expect(container.querySelector("img[data-brand-icon]")).toBeNull();
    expect(container.querySelector(`svg[viewBox="0 0 64 64"] path[d="${OWN_MARK_HILL}"]`)).not.toBeNull();

    act(() => setPageIcon("fedcba987654"));
    expect(screen.getByAltText("")).toHaveAttribute("src", "/icons/icon-192.png?v=fedcba987654");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("a data block with art that fails the check is the neutral look", () => {
    const page = pageTheme(ownArtLook()) as unknown as { art: { strokes: string[] } };
    page.art.strokes[0] = 'M0 0"/><script>';
    installPageTheme(block(JSON.stringify(page)));
    const { container } = render(<HeroArt />);
    expect(container.innerHTML).not.toContain("script");
    expect(container.querySelector(`path[d="${OWN_HERO.strokes[1]}"]`)).toBeNull();
  });
});

it("uses a unique alpha mask for an uploaded drawing in its theme colour", () => {
  const theme = ownArtLook();
  theme.art!.hero = { ...theme.art!.hero!, strokes: [], image: "a".repeat(64) };
  installPageTheme(block(JSON.stringify(pageTheme(theme))));
  const { container } = render(<><HeroArt /><HeroArt /></>);
  const masks = [...container.querySelectorAll("mask")];
  expect(masks).toHaveLength(2);
  expect(masks[0].id).not.toBe(masks[1].id);
  expect(container.querySelector("image")?.getAttribute("href")).toBe(`/api/portal/look-images/${"a".repeat(64)}.png`);
  expect(container.querySelector("rect")?.getAttribute("fill")).toBe("currentColor");
});
