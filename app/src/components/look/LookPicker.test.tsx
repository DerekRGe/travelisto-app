// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { look as en } from "@/i18n/en/look";
import { parseTheme, themeVars, type Theme, FONT_IDS } from "@/shared/theme";
import { ownArtLook, OWN_BACKDROP, OWN_HERO, OWN_MARK_HILL } from "@/test/own-art-look";
import { editColour } from "@/shared/theme-edit";
import { GALLERY, NEUTRAL_THEME } from "@/shared/theme-presets";
import { LookPicker, type GallerySave, type LookStart } from "./LookPicker";
import { LookPreview } from "./LookPreview";

afterEach(cleanup);

const STARTS: LookStart[] = [{ key: "plain", name: "Plain", theme: NEUTRAL_THEME, tag: "builtIn" }, ...GALLERY.map((g) => ({ key: g.id, name: g.name, theme: g.theme, tag: "builtIn" as const }))];

function Harness({ save, onTheme }: { save?: GallerySave; onTheme?: (t: Theme) => void }) {
  const [theme, setTheme] = useState<Theme>(NEUTRAL_THEME);
  const [key, setKey] = useState("plain");
  return (
    <LookPicker
      text={en}
      starts={STARTS}
      theme={theme}
      startKey={key}
      onChange={(t, k) => {
        setTheme(t);
        setKey(k);
        onTheme?.(t);
      }}
      saveToGallery={save}
    />
  );
}

const colourInput = (role: string) => document.querySelector<HTMLInputElement>(`input[type="color"][data-role="${role}"]`)!;

describe("LookPreview", () => {
  it("carries exactly the variables the page would be served, in the mode asked for", () => {
    const theme = GALLERY[0].theme;
    const { rerender } = render(<LookPreview theme={theme} mode="light" text={en} />);
    const box = screen.getByTestId("look-preview");
    const lightVars = Object.entries(themeVars(theme, "light", true));
    expect(lightVars).not.toHaveLength(0);
    for (const [k, v] of lightVars) expect(box.style.getPropertyValue(`--${k}`), k).toBe(v);
    rerender(<LookPreview theme={theme} mode="dark" text={en} />);
    const darkVars = Object.entries(themeVars(theme, "dark", true));
    expect(darkVars).not.toHaveLength(0);
    for (const [k, v] of darkVars) expect(box.style.getPropertyValue(`--${k}`), k).toBe(v);
    expect(box.getAttribute("data-theme")).toBe("dark");
  });

  it("follows a changed theme and drops a pinned colour the new theme no longer pins", () => {
    const pinned = GALLERY[0].theme;
    const { rerender } = render(<LookPreview theme={pinned} mode="dark" text={en} />);
    const box = screen.getByTestId("look-preview");
    expect(box.style.getPropertyValue("--on-accent")).toBe("#04191d");
    const edited = editColour(pinned, "accent", "#a02060");
    rerender(<LookPreview theme={edited} mode="dark" text={en} />);
    expect(box.style.getPropertyValue("--accent")).toBe(themeVars(edited, "dark", true).accent);
    expect(box.style.getPropertyValue("--on-accent")).toBe(themeVars(edited, "dark", true)["on-accent"]);
  });

  it("is a picture, not a control", () => {
    render(<LookPreview theme={NEUTRAL_THEME} mode="light" text={en} />);
    expect(screen.getByTestId("look-preview").hasAttribute("inert")).toBe(true);
  });
});

/** The editor opens on request (roadmap D.13). */
const openEditor = () => fireEvent.click(screen.getByRole("button", { name: en.edit }));

describe("LookPicker", () => {
  it("shows the gallery first, and the editor only on request, with no colour codes on its rows", () => {
    render(<Harness save={vi.fn<GallerySave>()} />);
    expect(screen.getAllByRole("radio")).toHaveLength(STARTS.length);
    expect(document.querySelector('input[type="color"]')).toBeNull();
    expect(screen.queryByTestId("look-preview")).toBeNull();
    const toggle = screen.getByRole("button", { name: en.edit });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    openEditor();
    expect(screen.getByRole("button", { name: en.editDone }).getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelectorAll('input[type="color"]')).toHaveLength(6);
    expect(screen.getByTestId("look-preview")).toBeTruthy();
    // The swatch is the colour; no row writes its code out (O-F16).
    expect(document.body.textContent).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it("editing a colour changes the candidate theme and the preview", () => {
    const seen: Theme[] = [];
    render(<Harness onTheme={(t) => seen.push(t)} />);
    openEditor();
    fireEvent.change(colourInput("accent"), { target: { value: "#a02060" } });
    expect(seen.at(-1)?.light.accent).toBe("#a02060");
    expect(screen.getByTestId("look-preview").style.getPropertyValue("--accent")).toBe("#a02060");
    expect(screen.getByTestId("contrast-ok")).toBeTruthy();
  });

  it("names the pair that does not read, in words, and says so in an alert", () => {
    render(<Harness />);
    openEditor();
    fireEvent.change(colourInput("ink"), { target: { value: "#d0d4d8" } });
    const alert = screen.getByTestId("contrast-failures");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain(en.pairs["ink/paper"]);
    expect(alert.textContent).toContain(en.tooHard);
  });

  it("offers fonts from the allowed list only, and sets them", () => {
    const seen: Theme[] = [];
    render(<Harness onTheme={(t) => seen.push(t)} />);
    openEditor();
    const heading = screen.getByLabelText(new RegExp(en.headingFont)) as HTMLSelectElement;
    expect([...heading.options].map((o) => o.value).sort()).toEqual([...FONT_IDS].sort());
    fireEvent.change(heading, { target: { value: "lora" } });
    expect(seen.at(-1)?.headingFont).toBe("lora");
  });

  it("choosing a card replaces the candidate with that look", () => {
    render(<Harness />);
    openEditor();
    fireEvent.click(screen.getByRole("radio", { name: new RegExp(GALLERY[1].name) }));
    expect(colourInput("accent").value).toBe(GALLERY[1].theme.light.accent);
  });

  it("the seal takes capital letters only and needs two", () => {
    const seen: Theme[] = [];
    render(<Harness onTheme={(t) => seen.push(t)} />);
    openEditor();
    const seal = screen.getByLabelText(new RegExp(en.seal)) as HTMLInputElement;
    fireEvent.change(seal, { target: { value: "r" } });
    expect(seen.at(-1)?.seal).toBeUndefined();
    fireEvent.change(seal, { target: { value: "ri9v" } });
    expect(seen.at(-1)?.seal).toBe("RIV");
  });

  describe("a look with its own backdrop and drawing (roadmap 5.17)", () => {
    const OWN_START: LookStart = { key: "suggested", name: "Suggested", theme: ownArtLook() };
    function OwnHarness({ save, onTheme }: { save?: GallerySave; onTheme?: (t: Theme) => void }) {
      const [theme, setTheme] = useState<Theme>(OWN_START.theme);
      const [key, setKey] = useState(OWN_START.key);
      return (
        <LookPicker
          text={en}
          starts={[OWN_START, ...STARTS]}
          theme={theme}
          startKey={key}
          onChange={(t, k) => {
            setTheme(t);
            setKey(k);
            onTheme?.(t);
          }}
          saveToGallery={save}
        />
      );
    }
    const select = (label: string) => screen.getByLabelText(new RegExp(`^${label}$`)) as HTMLSelectElement;

    it("offers it first as made for this trip, previews it, and a look without art does not offer it", () => {
      render(<OwnHarness />);
      openEditor();
      expect([...select(en.backdrop).options].map((o) => [o.value, o.text])[0]).toEqual(["own", en.backdropNames.own]);
      expect([...select(en.hero).options].map((o) => o.value)[0]).toBe("own");
      const preview = screen.getByTestId("look-preview");
      expect(preview.style.getPropertyValue("--backdrop-image")).toBe(themeVars(ownArtLook(), "light", true)["backdrop-image"]);
      // The preview's logo and drawing are the look's own shapes.
      expect(preview.querySelector(`path[d="${OWN_MARK_HILL}"]`)).not.toBeNull();
      expect(preview.querySelector(`path[d="${OWN_HERO.strokes[0]}"]`)).not.toBeNull();
      cleanup();
      render(<Harness />);
      openEditor();
      expect([...select(en.backdrop).options].map((o) => o.value)).not.toContain("own");
      expect([...select(en.hero).options].map((o) => o.value)).not.toContain("own");
    });

    it("choosing a built-in one drops the art, choosing the trip's own again brings it back, and Save to the gallery keeps it", async () => {
      const seen: Theme[] = [];
      const save = vi.fn<GallerySave>(async (name, theme) => ({ ok: true, started: { key: "look-abc", name, theme, tag: "mine" } }));
      render(<OwnHarness save={save} onTheme={(t) => seen.push(t)} />);
      openEditor();
      fireEvent.change(select(en.backdrop), { target: { value: "lattice" } });
      expect(seen.at(-1)?.backdrop).toBe("lattice");
      expect(seen.at(-1)?.art).toEqual({ hero: OWN_HERO });
      fireEvent.change(select(en.hero), { target: { value: "ridge" } });
      expect(seen.at(-1)?.art).toBeUndefined();
      expect(parseTheme(seen.at(-1))).toBeTruthy();
      // Still on offer, and back:
      fireEvent.change(select(en.backdrop), { target: { value: "own" } });
      fireEvent.change(select(en.hero), { target: { value: "own" } });
      expect(seen.at(-1)).toEqual(ownArtLook());
      fireEvent.change(screen.getByLabelText(new RegExp(en.galleryName)), { target: { value: "Hill town" } });
      fireEvent.click(screen.getByRole("button", { name: en.galleryAdd }));
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      expect(save.mock.calls[0]?.[1].art).toEqual({ hero: OWN_HERO, backdrop: OWN_BACKDROP });
    });
  });

  describe("save to the gallery", () => {
    it("is not offered to an account that may not add", () => {
      render(<Harness />);
      openEditor();
      expect(screen.queryByText(en.galleryAdd)).toBeNull();
    });

    it("refuses a bad name before asking the server, and a look that is hard to read", async () => {
      const save = vi.fn<GallerySave>();
      render(<Harness save={save} />);
      openEditor();
      fireEvent.change(screen.getByLabelText(new RegExp(en.galleryName)), { target: { value: "<b>x</b>" } });
      fireEvent.click(screen.getByRole("button", { name: en.galleryAdd }));
      expect((await screen.findByRole("alert")).textContent).toBe(en.nameErrors.characters);
      fireEvent.change(screen.getByLabelText(new RegExp(en.galleryName)), { target: { value: "Sea glass" } });
      fireEvent.change(colourInput("ink"), { target: { value: "#d0d4d8" } });
      fireEvent.click(screen.getByRole("button", { name: en.galleryAdd }));
      await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent === en.needsReadable)).toBe(true));
      expect(save).not.toHaveBeenCalled();
    });

    it("sends the trimmed name and the candidate theme, and starts from the saved look", async () => {
      const save = vi.fn<GallerySave>(async (name, theme) => ({ ok: true, started: { key: "look-abc", name, theme, tag: "mine" } }));
      render(<Harness save={save} />);
      openEditor();
      fireEvent.change(colourInput("accent"), { target: { value: "#a02060" } });
      fireEvent.change(screen.getByLabelText(new RegExp(en.galleryName)), { target: { value: "  Sea glass " } });
      fireEvent.click(screen.getByRole("button", { name: en.galleryAdd }));
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      expect(save.mock.calls[0][0]).toBe("Sea glass");
      expect(save.mock.calls[0][1].light.accent).toBe("#a02060");
      expect(await screen.findByText(en.galleryAdded("Sea glass"))).toBeTruthy();
    });
  });
});
