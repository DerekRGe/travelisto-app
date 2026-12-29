import { expect, type Page } from "@playwright/test";

/**
 * Anything drawn wider than the page, as a list of readable lines (`tag.class "text": N px past the right edge`).
 * The shell clips sideways overflow (`overflow-x-clip` on its wrapper), so the document's own scrollWidth reads 0 however wide a card is.
 * This reads each element instead: inside <main>, an element must end within main's edge; in the laptop sidebar, within the sidebar's; elsewhere
 * (header, tab bar), within the window.
 * Not counted: an element inside a scroller built to scroll sideways (`SIDEWAYS`: its class says so), hidden or zero-size elements,
 * visually hidden or decorative ones (aria-hidden, svg, images), and fixed or sticky ones. Text cut with an ellipsis (`truncate`) is a choice; a box that clips its content without one is reported, but not the map library's own container (`.maplibregl-map`), which clips its marks by design. Inside the map only its geographic marks (`.maplibregl-marker`) are skipped; its controls and popups are measured.
 */
export async function wideElements(page: Page): Promise<string[]> {
  return page.evaluate((sideways) => {
    const out: string[] = [];
    const main = document.querySelector("main");
    const edge = (el: Element) => {
      if (main?.contains(el)) return main.getBoundingClientRect().right;
      const aside = el.closest("aside");
      return aside ? aside.getBoundingClientRect().right : document.documentElement.clientWidth;
    };
    const describe = (el: Element, why: string) => {
      const cls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className.trim().split(/\s+/).slice(0, 3).join(".") : "";
      const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""} "${text}": ${why}`;
    };
    // Only a scroller whose class asks for sideways scrolling. The computed overflow-x cannot tell: a box that scrolls only down
    // (the sidebar's overflow-y-auto) computes overflow-x auto too, and would hide everything in it from this check.
    const scrolls = (el: Element) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if ((ox === "auto" || ox === "scroll") && p.matches(sideways)) return true;
      }
      return false;
    };
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed" || style.position === "sticky") continue;
      // Decoration may bleed past the edge on purpose (hero art, drawings, map tiles): the shell clips it and nothing is lost.
      if (el.closest(".sr-only, [class*='sr-only'], .skip-link, [inert], [aria-hidden='true'], svg, canvas, img, video, .home-hero-art")) continue;
      // A geographic mark (a pin, with its label and tip: maplibre's `.maplibregl-marker`) is placed in the map's coordinates: the far end of a flight sits off the
      // map to either side, clipped, while the map itself is held to the page's edge below. Only these marks are exempt: the map's controls
      // (`.maplibregl-ctrl`, the zoom and locate buttons) and an open popup (`.maplibregl-popup`) must still sit inside the page.
      if (el.closest(".maplibregl-marker")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || scrolls(el)) continue;
      if (r.right > edge(el) + 1) {
        out.push(describe(el, `${Math.round(r.right - edge(el))}px past the right edge`));
        continue;
      }
      const clips = style.overflowX === "hidden" || style.overflowX === "clip";
      // The map library's own container (`.maplibregl-map`) clips by design: its marks and popups are placed in the map's coordinates and
      // may sit outside its box while the map itself fits the page (a flaky "133px wider than the box" while tiles and marks settled).
      // Only this clip check skips it: the map's box is still held to the page's edge above, and so is everything else.
      if (el.classList.contains("maplibregl-map")) continue;
      if (clips && !el.querySelector("main") && (el.textContent ?? "").trim() && el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== "ellipsis") {
        out.push(describe(el, `content ${el.scrollWidth - el.clientWidth}px wider than the box, clipped`));
      }
    }
    return out;
  }, SIDEWAYS);
}

/**
 * The scrollers built to scroll sideways: a row of chips or tabs (`.scroll-x`), a guide's table (`.table-scroll`), and boxes that say
 * `overflow-x-auto` or scroll both ways (`overflow-auto`, the document reader). A new sideways scroller with another class goes here.
 */
const SIDEWAYS = ".scroll-x, .table-scroll, .overflow-x-auto, .overflow-x-scroll, .overflow-auto, .overflow-scroll";

/**
 * The page is ready to measure (roadmap Q.16): the route's own content is on the page and nothing about it is still moving.
 * An `h1` alone is not that: the shell draws it before the plan arrives. So wait, in order, for
 *  1. content under <main> beyond the heading, with no loading placeholder left (`[aria-busy]`, the skeleton's mark),
 *  2. the web fonts (text reflows when they arrive), and
 *  3. the document's height to read the same on three polls in a row (images, lists and the map settle the layout last).
 * Nothing here sleeps for a fixed time: each step polls its own condition, and a page that never settles fails the test with a timeout.
 */
export async function pageReady(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const main = document.querySelector("main");
          if (!main) return "no <main> yet";
          if (main.querySelector("[aria-busy]:not([aria-busy='false'])")) return "still loading (a placeholder is on the page)";
          const heading = main.querySelector("h1")?.textContent?.trim().length ?? 0;
          const all = (main.textContent ?? "").replace(/\s+/g, " ").trim().length;
          return all > heading ? "ready" : "only the heading is on the page";
        }),
      { message: "the route's content did not arrive" },
    )
    .toBe("ready");
  await page.evaluate(() => document.fonts.ready);
  const heights: number[] = [];
  await expect
    .poll(
      async () => {
        heights.push(await page.evaluate(() => document.documentElement.scrollHeight));
        const last3 = heights.slice(-3);
        return last3.length === 3 && last3.every((h) => h === last3[0]);
      },
      { message: "the page height kept changing" },
    )
    .toBe(true);
}

/**
 * Opens every closed disclosure (<details>) in the page content by pressing its summary, as a person does, and returns how many it opened.
 * A disclosure mounts its children only while open, so what is inside it cannot be measured until then. Opening one can reveal another, so it
 * repeats until none is closed. Then the page is made ready again (what opened has to load and settle before it is measured).
 */
export async function openDisclosures(page: Page): Promise<number> {
  let opened = 0;
  for (let round = 0; round < 5; round++) {
    const closed = page.locator("main details:not([open]) > summary:visible");
    const n = await closed.count();
    if (n === 0) break;
    for (let i = 0; i < n; i++) {
      // The DOM click a person's tap produces on a summary. A real pointer click is not used: a sticky bar or the map canvas can sit over a
      // summary scrolled to the edge of the window, and that overlap is the Add button / tab bar specs' to catch (roadmap Q.21), not this one's.
      await closed.first().evaluate((el) => (el as HTMLElement).click());
      opened++;
    }
  }
  await expect(page.locator("main details:not([open]) > summary:visible")).toHaveCount(0);
  await pageReady(page);
  return opened;
}

/**
 * Cards side by side that are not the same height (decided 2026-12-18, DESIGN.md -> Cards in a row are one height), and how many pairs of
 * cards side by side were measured (so a check can require that it measured something).
 *
 * A card is a box drawn as one: a border, a shadow or a fill of its own, rounded corners, at least 40 px tall and 100 px wide (chips and
 * buttons are not cards). For every grid or flex row on the page (open dialogs and sheets included), a child's card is the child itself or
 * the box it wraps down a chain of single children (`<li><a class="card">`). Cards are compared two ways:
 *  - in one row: children whose tops, middles or bottoms line up (a row aligned to the centre has different tops);
 *  - across columns: children that are each a column of cards (a two-column stack, as a masonry layout makes): the first card of each
 *    column against the others, then the second, and so on.
 * Every card in a row must be as tall as the tallest, within a pixel. Let the card fill its cell (`h-full`, or `display: flex` on the cell; a box
 * alone in a grid list's item already does, by the base rule in src/index.css), never size it to its own content, and never lay cards out
 * as separate columns.
 */
export async function cardRows(page: Page): Promise<{ problems: string[]; pairs: number }> {
  return page.evaluate(() => {
    const problems: string[] = [];
    let pairs = 0;
    const visible = (el: Element) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0 && s.position !== "absolute" && s.position !== "fixed";
    };
    const clear = (c: string) => /rgba\(.*, 0\)$|transparent/.test(c);
    const drawn = (el: Element) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.height < 40 || r.width < 100 || parseFloat(s.borderTopLeftRadius) < 8) return false;
      const border = parseFloat(s.borderTopWidth) > 0 && !clear(s.borderTopColor);
      return border || !clear(s.backgroundColor) || (s.boxShadow !== "none" && s.boxShadow !== "");
    };
    const cardOf = (child: Element): Element | null => {
      let el: Element | null = child;
      for (let depth = 0; el && depth < 4; depth++) {
        if (drawn(el)) return el;
        const kids: Element[] = [...el.children].filter(visible);
        el = kids.length === 1 ? kids[0] : null;
      }
      return null;
    };
    /** A child that is itself a column of cards (a flex column or a one-track grid holding two or more cards), as its cards in order. */
    const columnOf = (child: Element): Element[] | null => {
      const s = getComputedStyle(child);
      const stacked = (s.display === "flex" && s.flexDirection === "column") || (s.display === "grid" && s.gridTemplateColumns.trim().split(/\s+/).length === 1) || s.display === "block";
      if (!stacked) return null;
      const cards = [...child.children].filter(visible).map(cardOf).filter((c): c is Element => !!c);
      return cards.length >= 1 ? cards : null;
    };
    const height = (el: Element) => el.getBoundingClientRect().height;
    const describe = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
    const compare = (cards: Element[]) => {
      if (cards.length < 2) return;
      pairs += cards.length - 1;
      const hs = cards.map(height);
      const tallest = Math.max(...hs);
      if (hs.some((h) => h < tallest - 1)) problems.push(`${cards.map((c, i) => `"${describe(c)}" ${Math.round(hs[i])}px`).join(", ")}: cards side by side, not one height`);
    };
    const lined = (a: DOMRect, b: DOMRect) => Math.abs(a.top - b.top) <= 2 || Math.abs(a.bottom - b.bottom) <= 2 || Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) <= 2;
    for (const box of document.querySelectorAll<HTMLElement>("main *, body > div *, dialog *, [role='dialog'] *")) {
      if (box.closest("[aria-hidden='true'], [inert], svg")) continue;
      const s = getComputedStyle(box);
      const rowed = s.display === "grid" || s.display === "inline-grid" || ((s.display === "flex" || s.display === "inline-flex") && s.flexDirection === "row");
      if (!rowed) continue;
      const children = [...box.children].filter(visible);
      // Rows of cards: children whose own card lines up with another's, side by side (not one under the other).
      const cards = children.map((c) => ({ child: c, card: cardOf(c) })).filter((x): x is { child: Element; card: Element } => !!x.card);
      const rows: { child: Element; card: Element }[][] = [];
      for (const x of cards) {
        const r = x.child.getBoundingClientRect();
        const row = rows.find((g) => g.some((y) => { const q = y.child.getBoundingClientRect(); return lined(r, q) && (r.left >= q.right - 1 || q.left >= r.right - 1); }));
        if (row) row.push(x);
        else rows.push([x]);
      }
      for (const row of rows) compare(row.map((x) => x.card));
      // Columns of cards side by side: the n-th card of each column is compared.
      // Only columns that stand next to each other: tops lined up, no horizontal overlap (sections one under another are not columns).
      const stacks = children.filter((c) => !cardOf(c));
      const first = stacks[0]?.getBoundingClientRect();
      const beside = stacks.filter((c, i) => {
        const r = c.getBoundingClientRect();
        return !!first && Math.abs(r.top - first.top) <= 2 && stacks.slice(0, i).every((o) => { const q = o.getBoundingClientRect(); return r.left >= q.right - 1 || q.left >= r.right - 1; });
      });
      const columns = beside.length >= 2 ? beside.map(columnOf).filter((c): c is Element[] => !!c) : [];
      if (columns.length >= 2) for (let n = 0; n < Math.max(...columns.map((c) => c.length)); n++) compare(columns.map((c) => c[n]).filter((c): c is Element => !!c));
    }
    return { problems: [...new Set(problems)], pairs };
  });
}

/** The problems `cardRows` finds, as readable lines (an empty list when every row of cards is one height). */
export async function unevenCards(page: Page): Promise<string[]> {
  return (await cardRows(page)).problems;
}
