// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepCreditSmall } from "./credit";

/** The map's credit folds into its "i" button where it would cover a good part of the map, and is never removed (roadmap D.18b). */
function mapWith(creditSize: { w: number; h: number }) {
  const host = document.createElement("div");
  host.innerHTML = `<details class="maplibregl-ctrl-attrib maplibregl-compact maplibregl-compact-show"><summary></summary><div class="maplibregl-ctrl-attrib-inner">Data from</div></details>`;
  const credit = host.querySelector("details")!;
  host.getBoundingClientRect = () => ({ width: 300, height: 400 }) as DOMRect;
  credit.getBoundingClientRect = () => ({ width: creditSize.w, height: creditSize.h }) as DOMRect;
  return { host, credit };
}

const SHOWN = "maplibregl-compact-show";
let resized: () => void = () => {};

describe("keepCreditSmall", () => {
  afterEach(() => vi.unstubAllGlobals());
  const observer = () =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(f: () => void) {
          resized = f;
        }
        observe() {}
        disconnect() {}
      },
    );

  it("leaves a credit that is a thin line open", () => {
    observer();
    const { host, credit } = mapWith({ w: 280, h: 24 });
    keepCreditSmall(host);
    expect(credit.classList.contains(SHOWN)).toBe(true);
  });

  it("folds a credit that covers a good part of the map into its button, keeping its words in the page", () => {
    observer();
    const { host, credit } = mapWith({ w: 290, h: 130 });
    keepCreditSmall(host);
    expect(credit.classList.contains(SHOWN)).toBe(false);
    expect(credit.querySelector(".maplibregl-ctrl-attrib-inner")?.textContent).toBe("Data from");
  });

  it("leaves a credit a person opened with the button alone", () => {
    observer();
    const { host, credit } = mapWith({ w: 290, h: 130 });
    keepCreditSmall(host);
    credit.querySelector("summary")!.click();
    credit.classList.add(SHOWN);
    resized();
    expect(credit.classList.contains(SHOWN)).toBe(true);
  });
});
