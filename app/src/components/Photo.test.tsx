// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OptionalPhotos, usePhotoAvailability } from "./OptionalPhotos";
import { Photo, PhotoCredit, PhotoCreditCorner, PhotoCredits } from "./Photo";

const photo = { file: "abcdef012345", thumb: "/api/img/abcdef012345-t.webp", medium: "/api/img/abcdef012345-m.webp", full: "/api/img/abcdef012345-f.webp" };

describe("Photo", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.dispatchEvent(new Event("online"));
  });

  it("shows an image that was already loaded (cache) even though onLoad never fires", () => {
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(320);
    const { container } = render(<Photo photo={photo} className="size-14" />);
    expect(container.querySelector("img")?.className).toContain("opacity-100");
  });

  it("stays hidden until it loads, and falls back to the icon tile without a photo", () => {
    const { container, rerender } = render(<Photo photo={photo} />);
    expect(container.querySelector("img")?.className).toContain("opacity-0");
    rerender(<Photo />);
    expect(container.querySelector("img")).toBeNull();
  });

  it("gives a phone the medium photo, then the full one if that fails, then the icon tile", () => {
    vi.stubGlobal("screen", { width: 390, height: 844 });
    const { container } = render(<Photo photo={photo} size="full" />);
    const src = () => container.querySelector("img")?.getAttribute("src");
    expect(src()).toBe(photo.medium);
    fireEvent.error(container.querySelector("img")!);
    expect(src()).toBe(photo.full);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
  });

  it("gives a bigger screen the full photo", () => {
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    const { container } = render(<Photo photo={photo} size="full" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(photo.full);
  });
});

describe("OptionalPhotos", () => {
  const second = { ...photo, file: "b", thumb: "/b-t", medium: "/b-m", full: "/b-f" };
  afterEach(() => window.dispatchEvent(new Event("online")));

  it("keeps a tile when one fails, folds away only when none can load, and opens again online", () => {
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    const { container } = render(<OptionalPhotos photos={[photo, second]} />);
    const wrap = () => container.querySelector(".photo-collapse")!;
    const failAll = (img: Element) => {
      fireEvent.error(img);
      fireEvent.error(container.querySelector(`img[src="${photo.medium}"], img[src="${second.medium}"]`)!);
    };
    failAll(container.querySelector("img")!);
    expect(wrap().className).not.toContain("is-gone");
    expect(container.querySelector("svg")).not.toBeNull(); // the failed one is artwork, not a blank tile
    failAll(container.querySelector("img")!);
    expect(wrap().className).toContain("is-gone");
    act(() => window.dispatchEvent(new Event("online")));
    expect(wrap().className).not.toContain("is-gone");
    expect(container.querySelectorAll("img")).toHaveLength(2);
  });

  it("starts folded for photos already known to be missing, so going back doesn't reflow", () => {
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    const first = render(<OptionalPhotos photos={[photo]} />);
    fireEvent.error(first.container.querySelector("img")!);
    fireEvent.error(first.container.querySelector("img")!);
    first.unmount();
    const { container } = render(<OptionalPhotos photos={[photo]} />);
    expect(container.querySelector(".photo-collapse")!.className).toContain("is-gone");
  });
});

describe("Photo's failure state", () => {
  afterEach(() => window.dispatchEvent(new Event("online")));

  it("has an image role when it has alt text, and no skeleton shimmer", () => {
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    const { container, getByRole } = render(<Photo photo={photo} alt="The Temple" size="thumb" />);
    fireEvent.error(container.querySelector("img")!);
    expect(getByRole("img", { name: "The Temple" })).toBeTruthy();
    expect(container.querySelector(".skeleton, .animate-pulse")).toBeNull();
  });
});

describe("retrying after a failure", () => {
  const big = { width: 1440, height: 900 };
  let clock = 1_000_000;
  const probes: { src: string; onload?: () => void; onerror?: () => void }[] = [];
  const later = (ms: number) => {
    clock += ms;
  };
  beforeEach(() => {
    probes.length = 0;
    vi.stubGlobal("screen", big);
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    vi.stubGlobal("Image", class { src = ""; constructor() { probes.push(this as never); } });
  });
  afterEach(() => window.dispatchEvent(new Event("online")));
  const failThumb = () => {
    const r = render(<Photo photo={photo} size="thumb" />);
    fireEvent.error(r.container.querySelector("img")!);
    return r;
  };

  it("doesn't retry straight away, but does on a remount a minute later", () => {
    failThumb().unmount();
    expect(render(<Photo photo={photo} size="thumb" />).container.querySelector("img")).toBeNull();
    later(61_000);
    expect(render(<Photo photo={photo} size="thumb" />).container.querySelector("img")).not.toBeNull();
  });

  it("retries on wake once the wait is over, and fails quietly again without looping", () => {
    const { container } = failThumb();
    act(() => window.dispatchEvent(new Event("focus")));
    expect(container.querySelector("img")).toBeNull(); // too soon
    later(61_000);
    act(() => window.dispatchEvent(new Event("focus")));
    const img = container.querySelector("img")!;
    expect(img).not.toBeNull();
    fireEvent.error(img);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(container.querySelector("img")).toBeNull();
  });

  const foldAway = () => {
    const r = render(<OptionalPhotos photos={[photo]} size="thumb" />);
    fireEvent.error(r.container.querySelector("img")!);
    expect(r.container.querySelector(".is-gone")).not.toBeNull();
    return r;
  };

  it("reopens a folded space on wake when a blip has passed, with no online event", async () => {
    const { container } = foldAway();
    later(61_000);
    act(() => window.dispatchEvent(new Event("focus")));
    expect(container.querySelector(".is-gone")).not.toBeNull(); // still folded until it really loads
    await act(async () => probes[0].onload!());
    expect(container.querySelector(".is-gone")).toBeNull();
  });

  it("keeps a really missing photo folded, probing at most once a minute", async () => {
    const { container } = foldAway();
    later(61_000);
    act(() => window.dispatchEvent(new Event("focus")));
    await act(async () => probes[0].onerror!());
    for (let i = 0; i < 5; i++) act(() => window.dispatchEvent(new Event("focus")));
    expect(probes).toHaveLength(1);
    expect(container.querySelector(".is-gone")).not.toBeNull();
  });

  it("a remount after the wait stays folded while it checks, so the page doesn't reflow", () => {
    foldAway().unmount();
    later(61_000);
    const { container } = render(<OptionalPhotos photos={[photo]} size="thumb" />);
    expect(container.querySelector(".is-gone")).not.toBeNull();
    expect(probes).toHaveLength(1);
  });
});

describe("photo credits", () => {
  it("a list that follows its photos goes once none of them can show", () => {
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    const failing = { ...photo, credit: "Photo: A", file: "gone-1", thumb: "/g-t", medium: "/g-m", full: "/g-f" };
    function Group() {
      const availability = usePhotoAvailability([failing]);
      return (
        <>
          <OptionalPhotos photos={[failing]} availability={availability} />
          <PhotoCredits photos={[failing].filter((p) => !availability.gone.has(p.file))} />
        </>
      );
    }
    const { container } = render(<Group />);
    expect(container.querySelector("details")).not.toBeNull();
    fireEvent.error(container.querySelector("img")!);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("details")).toBeNull();
  });

  const credited = { ...photo, credit: "Photo: Jane / Wikimedia Commons", title: "Old Wall", license: "CC BY-SA 4.0", source_url: "https://commons.wikimedia.org/wiki/File:A.jpg", license_url: "https://creativecommons.org/licenses/by-sa/4.0", modifications: "Resized" };

  it("links the source and the licence separately and says the photo was changed", () => {
    const { getByRole, container } = render(<PhotoCredit photo={credited} />);
    expect(getByRole("link", { name: /Jane/ }).getAttribute("href")).toBe(credited.source_url);
    expect(getByRole("link", { name: "CC BY-SA 4.0" }).getAttribute("href")).toBe(credited.license_url);
    expect(container.textContent).toContain("resized and cropped");
  });

  it("shows a credit with no licence as just the credit, inventing nothing", () => {
    const { container, queryByRole } = render(<PhotoCredit photo={{ ...photo, credit: "Photo: MICHELIN Guide" }} />);
    expect(container.textContent).toBe("Photo: MICHELIN Guide");
    expect(queryByRole("link")).toBeNull();
  });

  it("credits a photo a traveler uploaded to them by name, with no link and no licence (roadmap O.9)", () => {
    const { container, queryByRole } = render(<PhotoCredit photo={{ ...photo, uploaded_by: "Casey", modifications: "Resized and re-encoded on the phone" }} />);
    expect(container.textContent).toBe("Photo: Casey");
    expect(queryByRole("link")).toBeNull();
  });

  it("folds nothing when no photo has a credit, and one entry per credited photo otherwise", () => {
    expect(render(<PhotoCredits photos={[photo]} />).container.querySelector("details")).toBeNull();
    const { container } = render(<PhotoCredits photos={[credited, photo]} />);
    expect(container.querySelectorAll("details p")).toHaveLength(1);
  });

  it("gives a panel photo a named control that holds the credit", () => {
    const { container, getByLabelText } = render(<PhotoCreditCorner photo={credited} />);
    expect(getByLabelText("Photo credit").tagName).toBe("SUMMARY");
    expect(container.querySelector("details")?.textContent).toContain("Jane");
  });
});
