import type { Locator, Page } from "@playwright/test";

/**
 * Where the phone's Add button is, against what a person reads or presses (roadmap Q.21).
 *
 * The page content is everything inside <main>: every element with text of its own (its text, measured line by line) and every
 * control (links, buttons, fields, summaries). Each is cut to the part of the window the page actually shows, which is the window
 * minus the sticky header and the fixed tab bar: those bars are chrome that content scrolls under on purpose, and the Add button
 * is allowed to share space with chrome, never with content. An element is reported when its visible part meets the button's box.
 */
export interface Covered {
  what: string;
  /** The covered part, in window pixels. */
  box: { x: number; y: number; w: number; h: number };
}

export async function coveredByButton(page: Page, button: Locator): Promise<Covered[]> {
  const handle = await button.elementHandle();
  if (!handle) throw new Error("the Add button is not on the page");
  return page.evaluate((btn) => {
    const b = btn.getBoundingClientRect();
    const header = document.querySelector("header")?.getBoundingClientRect();
    const tabbar = document.querySelector("nav.tabbar")?.getBoundingClientRect();
    const top = header ? Math.max(0, header.bottom) : 0;
    const bottom = tabbar && tabbar.height > 0 ? Math.min(window.innerHeight, tabbar.top) : window.innerHeight;
    const main = document.querySelector("main");
    if (!main) return [];
    const out: { what: string; box: { x: number; y: number; w: number; h: number } }[] = [];
    const meets = (r: { left: number; right: number; top: number; bottom: number }, what: string) => {
      const l = Math.max(r.left, b.left, 0);
      const rt = Math.min(r.right, b.right, window.innerWidth);
      const t = Math.max(r.top, b.top, top);
      const bt = Math.min(r.bottom, b.bottom, bottom);
      if (rt - l > 1 && bt - t > 1) out.push({ what, box: { x: Math.round(l), y: Math.round(t), w: Math.round(rt - l), h: Math.round(bt - t) } });
    };
    const CONTROL = "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=switch], [tabindex]:not([tabindex='-1'])";
    for (const el of main.querySelectorAll<HTMLElement>("*")) {
      if (btn.contains(el) || el.closest("[inert], .sr-only")) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const name = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || el.getAttribute("aria-label") || el.tagName.toLowerCase();
      if (el.matches(CONTROL)) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) meets(r, `control ${el.tagName.toLowerCase()} "${name}"`);
      }
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !(node.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) meets(r, `text "${(node.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}"`);
      }
    }
    return out;
  }, handle);
}

/** Content under the tab bar at the end of the page: the last row must scroll clear of it. */
export async function underTabBar(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bar = document.querySelector("nav.tabbar")?.getBoundingClientRect();
    const main = document.querySelector("main");
    if (!bar || !main) return [];
    const out: string[] = [];
    for (const el of main.querySelectorAll<HTMLElement>("*")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || el.closest(".sr-only, [inert]")) continue;
      for (const node of el.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE || !(node.textContent ?? "").trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0 && r.bottom > bar.top + 1) out.push(`text "${(node.textContent ?? "").trim().slice(0, 40)}" ends ${Math.round(r.bottom - bar.top)}px under the tab bar`);
      }
    }
    return out;
  });
}
