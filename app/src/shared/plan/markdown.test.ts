import { describe, expect, it } from "vitest";
import { renderMarkdown, type State } from "./markdown";

const state = (paths: Record<string, string> = {}): State => ({ errors: [], pathToSlug: new Map(Object.entries(paths)) });
const ctx = { file: "itinerary/a.md", slug: "itinerary/a" };

describe("the markdown renderer on its own (roadmap 3.14)", () => {
  it("gives headings ids and lists them", () => {
    const r = renderMarkdown("# One\n\n## Two words\n", ctx, state());
    expect(r.html).toContain('<h1 id="one">One</h1>');
    expect(r.headings).toEqual([{ id: "one", text: "One", depth: 1 }, { id: "two-words", text: "Two words", depth: 2 }]);
  });

  it("rewrites a link between plan files to its page, and opens a web link in a new tab", () => {
    const st = state({ "itinerary/b.md": "itinerary/b" });
    const r = renderMarkdown("[next](b.md#top) and [web](https://example.com)", ctx, st);
    expect(r.html).toContain('href="/itinerary/b#top"');
    expect(r.html).toContain('target="_blank"');
    expect(r.html).toContain('rel="noopener noreferrer"');
  });

  it("tags tasks by their marker, and says when one has none", () => {
    const st = state();
    const r = renderMarkdown("- [ ] Pack <!-- task-id:pack -->\n- [x] Book <!-- task-id:book -->\n- [ ] No marker\n", ctx, st);
    expect(r.tasks).toEqual([{ id: "pack", text: "Pack", done: false }, { id: "book", text: "Book", done: true }]);
    expect(st.errors.join("\n")).toContain("missing a stable <!-- task-id");
  });

  it("drops raw html: what is typed cannot add a script to the page", () => {
    const r = renderMarkdown("Hi <script>alert(1)</script> <img src=x onerror=alert(1)>", ctx, state());
    expect(r.html).not.toMatch(/<script|<img|onerror/);
  });

  it("removes the href of a javascript: or data: link, in any case or with entities", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "vbscript:x", "&#106;avascript:alert(1)"]) {
      const r = renderMarkdown(`[x](${bad}) and <${bad}>`, ctx, state());
      expect(r.html, bad).not.toMatch(/href="?(javascript|data|vbscript)/i);
      expect(r.html, bad).not.toMatch(/<script/);
    }
    expect(renderMarkdown("[x](javascript:alert(1))", ctx, state()).html).toContain("<a>x</a>");
  });

  it("keeps http, https, mailto and relative links", () => {
    const r = renderMarkdown("[a](http://e.com) [b](https://e.com) [c](mailto:a@e.com) [d](/x/y) [e](#top) [f](../z)", ctx, state());
    for (const h of ["http://e.com", "https://e.com", "mailto:a@e.com", "/x/y", "#top", "../z"]) expect(r.html).toContain(`href="${h}"`);
  });

  it("keeps a link or image whose scheme is written in capitals, and still drops a bad one in mixed case", () => {
    const r = renderMarkdown("[a](HTTPS://Example.com/Path) [b](MAILTO:x@example.com) ![i](HTTPS://e.com/P.png) [c](JaVaScRiPt:alert(1))", ctx, state());
    expect(r.html).toContain('href="https://Example.com/Path"');
    expect(r.html).toContain('href="mailto:x@example.com"');
    expect(r.html).toContain('src="https://e.com/P.png"');
    expect(r.html).not.toMatch(/javascript/i);
  });

  it("keeps what the pipeline needs: task checkboxes, heading ids without a prefix, the attributes the repo plugin adds", () => {
    const r = renderMarkdown("# Top\n\n- [ ] Pack <!-- task-id:pack -->\n- [x] Book <!-- task-id:book -->\n", ctx, state());
    expect(r.html).toContain('id="top"');
    expect(r.html).not.toContain("user-content-");
    expect(r.html).toContain('data-task-id="pack"');
    const items = r.html.match(/<li [^>]*data-task-id="[^"]+"[^>]*>.*?<\/li>/gs) ?? [];
    expect(items).toHaveLength(2);
    for (const [i, item] of items.entries()) {
      const input = item.match(/<input [^>]*>/)?.[0] ?? "";
      expect(input, item).toMatch(/type="checkbox"/);
      expect(input, item).toMatch(/\bdisabled\b/);
      expect(/\bchecked\b/.test(input), item).toBe(i === 1);
    }
    expect(r.html).toContain("task-list-item");
  });

  it("is pure: the same text gives the same html twice", () => {
    const text = "## Day\n\n- [ ] Pack <!-- task-id:a -->\n\n`itinerary/b.md`\n";
    expect(renderMarkdown(text, ctx, state({ "itinerary/b.md": "itinerary/b" })).html).toBe(renderMarkdown(text, ctx, state({ "itinerary/b.md": "itinerary/b" })).html);
  });
});
