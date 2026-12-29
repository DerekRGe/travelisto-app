import { describe, expect, it } from "vitest";
import { scanImports, resolveSpecifier } from "./related-graph";
import { type AppModel, type Graph, type RelatedMap, formatSelection, matchRoute, parseRouteTable, readImports, routeKeyOf, SELF, selectRelated } from "./related-select";

describe("the route table", () => {
  const source = `
import HomePage from "@/pages/HomePage";
import { DocRoute } from "@/pages/DocPage";
  // { path: "commented", ...page(() => import("@/pages/Gone")) },
  { index: true, element: <HomePage /> },
  { path: TRIP_HUB.slice(1), ...travelersPage(() => import("@/pages/HubPage")) },
  { path: "itinerary/:date",...byRole(() => import("@/pages/FamilyDayPage"), () => import("@/pages/DayPage")) },
  { path: "family", element: <Navigate to="/people" replace /> },
  ...SETTINGS_SECTIONS.map((s) => ({ path: s.to.slice(1), ...page(() => import("@/pages/SettingsPage")) })),
  { path: "*", element: <DocRoute /> },
`;
  const routes = parseRouteTable(source, { TRIP_HUB: "/trip" });

  it("reads each page route, lazy or imported, with every page that draws it", () => {
    expect(routes).toEqual([
      { pattern: "/", specifiers: ["@/pages/HomePage"] },
      { pattern: "/trip", specifiers: ["@/pages/HubPage"] },
      { pattern: "/itinerary/:date", specifiers: ["@/pages/FamilyDayPage", "@/pages/DayPage"] },
      { pattern: "/settings/:section", specifiers: ["@/pages/SettingsPage"] },
      { pattern: "/*", specifiers: ["@/pages/DocPage"] },
    ]);
  });

  it("a page declared in the route table's own file is drawn by that file", () => {
    const table = `import Other from "./Other";\nfunction HelpWithFeedback() {\n  return null;\n}\n  { path: "help", element: <HelpWithFeedback /> },\n  { path: "other", element: <Other /> },\n`;
    expect(parseRouteTable(table, {})).toEqual([
      { pattern: "/help", specifiers: [SELF] },
      { pattern: "/other", specifiers: ["./Other"] },
    ]);
  });

  it("reads default and named imports", () => {
    expect(readImports(`import A from "a";\nimport { B, C as D } from "b";\nimport type { E } from "e";`)).toEqual({ A: "a", B: "b", D: "b" });
  });

  it("matches an address to the route the router would pick", () => {
    const patterns = routes.map((r) => r.pattern);
    expect(matchRoute("/", patterns)).toBe("/");
    expect(matchRoute("/trip", patterns)).toBe("/trip");
    expect(matchRoute("/itinerary/2027-02-10", patterns)).toBe("/itinerary/:date");
    expect(matchRoute("/settings/account", patterns)).toBe("/settings/:section");
    expect(matchRoute("/food/michelin-guide", patterns)).toBe("/*");
    expect(matchRoute("/invite/abc", patterns)).toBeUndefined(); // the Worker's page, not the app's catch-all
  });

  it("prefers a fixed segment to a parameter, and a parameter to a splat", () => {
    const patterns = ["/itinerary/:date", "/itinerary/hours", "/plan/edit/*", "/*"];
    expect(matchRoute("/itinerary/hours", patterns)).toBe("/itinerary/hours");
    expect(matchRoute("/plan/edit/restaurants/x1", patterns)).toBe("/plan/edit/*");
    expect(matchRoute("/plan/edit", patterns)).toBe("/plan/edit/*");
  });

  it("names the app by host and gives no id in the key", () => {
    const patterns = ["/itinerary/:date"];
    expect(routeKeyOf("http://127.0.0.1:4173/itinerary/2027-02-10?x=1#a", patterns, [])).toBe("trip:/itinerary/:date");
    expect(routeKeyOf("http://portal.localhost:4173/admin/trips/9", [], ["/admin/trips/:id"])).toBe("portal:/admin/trips/:id");
    expect(routeKeyOf("about:blank", patterns, [])).toBeUndefined();
  });
});

describe("the import graph", () => {
  it("reads static, dynamic and side-effect imports, and leaves type imports out", () => {
    const got = scanImports(`
import "./index.css";
import { a } from "@/lib/a";
import type { T } from "@/lib/types";
import {
  b,
  c,
} from "./b";
export * from "./re";
const Lazy = () => import("@/pages/Lazy");
`);
    expect(got.static.sort()).toEqual(["./b", "./index.css", "./re", "@/lib/a"]);
    expect(got.dynamic).toEqual(["@/pages/Lazy"]);
  });

  it("resolves an alias, a relative path and an index file; a package is nothing", () => {
    const files = new Set(["src/lib/a.ts", "src/components/x/index.tsx", "src/pages/P.tsx", "src/index.css"]);
    const has = (f: string) => files.has(f);
    expect(resolveSpecifier("src/pages/P.tsx", "@/lib/a", has)).toBe("src/lib/a.ts");
    expect(resolveSpecifier("src/pages/P.tsx", "../components/x", has)).toBe("src/components/x/index.tsx");
    expect(resolveSpecifier("src/main.tsx", "./index.css", has)).toBe("src/index.css");
    expect(resolveSpecifier("src/main.tsx", "react", has)).toBeUndefined();
  });
});

// A small app: a shell and ten pages. Pages 0 and 1 are the spec's own; `Shared` is drawn by most.
const pages = Array.from({ length: 10 }, (_, i) => `src/pages/P${i}.tsx`);
const graph: Graph = {
  "src/main.tsx": { static: ["src/app/router.tsx", "src/app/Shell.tsx"], dynamic: [] },
  "src/app/router.tsx": { static: ["src/pages/P0.tsx"], dynamic: pages.slice(1) },
  "src/app/Shell.tsx": { static: ["src/components/AddButton.tsx"], dynamic: [] },
  "src/components/AddButton.tsx": { static: [], dynamic: [] },
  ...Object.fromEntries(
    pages.map((p, i) => [p, { static: [...(i < 6 ? ["src/components/Shared.tsx"] : []), ...(i === 1 ? ["src/components/OnlyOne.tsx"] : [])], dynamic: i === 2 ? ["src/lib/lazy.ts"] : [] }]),
  ),
  "src/components/Shared.tsx": { static: ["src/lib/util.ts"], dynamic: [] },
  "src/components/OnlyOne.tsx": { static: [], dynamic: [] },
  "src/lib/util.ts": { static: [], dynamic: [] },
  "src/lib/lazy.ts": { static: [], dynamic: [] },
  "e2e/a.spec.ts": { static: ["e2e/sign-in.ts"], dynamic: [] },
  "e2e/b.spec.ts": { static: ["e2e/sign-in.ts", "e2e/only-b.ts"], dynamic: [] },
  "e2e/c.spec.ts": { static: [], dynamic: [] },
  "e2e/sign-in.ts": { static: [], dynamic: [] },
  "e2e/only-b.ts": { static: [], dynamic: [] },
};
const apps: Record<string, AppModel> = {
  trip: { roots: ["src/main.tsx"], routes: pages.map((p, i) => ({ pattern: `/p${i}`, entries: [p] })) },
};
const map: RelatedMap = {
  generated: { command: "", at: "", commit: "", note: "" },
  specs: {
    "e2e/a.spec.ts": { hash: "a1", routes: ["trip:/p0", "trip:/p1"], core: 0 },
    "e2e/b.spec.ts": { hash: "b1", routes: ["trip:/p1", "trip:/p2"], core: 2 },
    "e2e/c.spec.ts": { hash: "c1", routes: ["trip:/p9"], core: 1 },
  },
};
const specs = { "e2e/a.spec.ts": "a1", "e2e/b.spec.ts": "b1", "e2e/c.spec.ts": "c1" };
const pick = (changed: string[], over: Partial<{ specs: Record<string, string> }> = {}) => selectRelated({ map, graph, apps, specs: over.specs ?? specs, changed });

describe("which journeys a changed file selects", () => {
  it("a page file selects the specs that opened its page", () => {
    const sel = pick(["src/pages/P1.tsx"]);
    expect(sel.specs).toEqual(["e2e/a.spec.ts", "e2e/b.spec.ts"]);
    expect(sel.fallback).toEqual([]);
  });

  it("a component only one page draws selects that page's specs", () => {
    expect(pick(["src/components/OnlyOne.tsx"]).specs).toEqual(["e2e/a.spec.ts", "e2e/b.spec.ts"]);
  });

  it("a lazy chunk a page loads counts as the page", () => {
    expect(pick(["src/lib/lazy.ts"]).specs).toEqual(["e2e/b.spec.ts"]);
  });

  it("a shared component, drawn by most pages, answers the fallback and names the core journeys", () => {
    const sel = pick(["src/components/Shared.tsx"]);
    expect(sel.fallback).toEqual(["src/components/Shared.tsx: reaches 6 of 10 trip routes"]);
    expect(sel.core).toEqual(["e2e/b.spec.ts", "e2e/c.spec.ts"]);
    expect(sel.specs).toEqual([]);
  });

  it("what a file imports for the shared component is shared too", () => {
    expect(pick(["src/lib/util.ts"]).fallback).toHaveLength(1);
  });

  it("the app shell is every page", () => {
    expect(pick(["src/app/Shell.tsx"]).fallback[0]).toMatch(/shell/);
    expect(pick(["src/components/AddButton.tsx"]).fallback[0]).toMatch(/shell/);
    expect(pick(["src/main.tsx"]).fallback).toHaveLength(1);
  });

  it("a unit test, a worker file or a file nothing imports selects nothing, and says why", () => {
    const sel = pick(["src/pages/P1.test.tsx", "worker/index.ts", "src/lib/orphan.ts"]);
    expect(sel.specs).toEqual([]);
    expect(sel.fallback).toEqual([]);
    expect(sel.ignored.map((i) => i.file)).toEqual(["src/pages/P1.test.tsx", "worker/index.ts", "src/lib/orphan.ts"]);
  });

  it("a changed spec always runs, even when the map has never seen it", () => {
    const sel = pick(["e2e/new.spec.ts"], { specs: { ...specs, "e2e/new.spec.ts": "n1" } });
    expect(sel.specs).toEqual(["e2e/new.spec.ts"]);
    expect(sel.stale.unmapped).toEqual(["e2e/new.spec.ts"]);
  });

  it("a deleted spec selects nothing to run, and says why", () => {
    const sel = pick(["e2e/gone.spec.ts"]);
    expect(sel.specs).toEqual([]);
    expect(sel.fallback).toEqual([]);
    expect(sel.ignored).toEqual([{ file: "e2e/gone.spec.ts", why: "a deleted spec: nothing to run" }]);
  });

  it("says when the map is older than a spec", () => {
    expect(pick([], { specs: { ...specs, "e2e/b.spec.ts": "b2" } }).stale.older).toEqual(["e2e/b.spec.ts"]);
  });

  it("a helper only one spec imports selects that spec; one most specs import is the fallback", () => {
    expect(pick(["e2e/only-b.ts"]).specs).toEqual(["e2e/b.spec.ts"]);
    expect(pick(["e2e/sign-in.ts"]).fallback).toEqual(["e2e/sign-in.ts: a helper 2 of 3 specs import"]);
  });

  it("a changed page and a changed shell file give both the fallback and the page's specs", () => {
    const sel = pick(["src/pages/P9.tsx", "src/app/Shell.tsx"]);
    expect(sel.specs).toEqual(["e2e/c.spec.ts"]);
    expect(sel.fallback).toHaveLength(1);
  });

  it("prints the command to run, and what it chose", () => {
    const lines = formatSelection(pick(["src/pages/P1.tsx"]), "npm run e2e:related -- src/pages/P1.tsx");
    expect(lines).toContain("Related journeys (2): e2e/a.spec.ts e2e/b.spec.ts");
    expect(lines.at(-1)).toBe("Run: npm run e2e:related -- src/pages/P1.tsx");
    expect(formatSelection(pick(["src/pages/P1.test.tsx"]), "x")).toContain("No journey is related to these files.");
  });
});
