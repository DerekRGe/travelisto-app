/**
 * The related-journeys choice against the real tree and the committed map (e2e/related-map.json): the parts of roadmap T.10's
 * done-when that need the real files. The rules are tested with a made-up tree in related-select.test.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildGraph, readApps, readSpecs } from "./related-graph";
import { type RelatedMap, selectRelated } from "./related-select";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const map: RelatedMap = JSON.parse(readFileSync(path.join(root, "e2e/related-map.json"), "utf8"));
const graph = buildGraph(root);
const apps = readApps(root);
const specs = readSpecs(root);
const pick = (changed: string[]) => selectRelated({ map, graph, apps, specs, changed });

describe("the route tables", () => {
  it("find every page the router and the portal draw", () => {
    const lazy = readFileSync(path.join(root, "src/app/router.tsx"), "utf8").match(/import\("@\/pages\//g)?.length ?? 0;
    expect(lazy).toBeGreaterThan(30);
    // every lazy import is on a route line: a changed way of writing a route would lose pages here first
    const seen = new Set(apps.trip.routes.flatMap((r) => r.entries));
    expect(seen.size).toBeGreaterThanOrEqual(lazy - 5);
    expect(Object.values(apps)).not.toHaveLength(0);
    const routes = Object.values(apps).flatMap((app) => app.routes);
    expect(routes).not.toHaveLength(0);
    for (const r of routes) expect(r.entries.length, r.pattern).toBeGreaterThan(0);
    // the portal's help page is a wrapper declared in the route table's own file: it is a route of its own, not the catch-all's
    expect(apps.portal.routes.find((r) => r.pattern === "/help")?.entries).toEqual(["src/portal/PortalApp.tsx"]);
  });

  it("hold every route the map recorded (a renamed route means the map must be made again)", () => {
    const known = new Set(Object.entries(apps).flatMap(([name, a]) => a.routes.map((r) => `${name}:${r.pattern}`)));
    const opened = Object.entries(map.specs).flatMap(([spec, entry]) => entry.routes.map((route) => ({ spec, route })));
    expect(opened).not.toHaveLength(0);
    for (const { spec, route } of opened) expect(known.has(route), `${spec} opened ${route}`).toBe(true);
  });
});

describe("related journeys, on the real tree", () => {
  it("a page file selects the specs that opened its page", () => {
    const sel = pick(["src/pages/FoodPage.tsx"]);
    expect(sel.fallback).toEqual([]);
    expect(sel.specs.length).toBeGreaterThan(0);
    for (const s of sel.specs) expect(map.specs[s].routes).toContain("trip:/food");
  });

  it("a component every page uses, and the app shell, answer the fallback", () => {
    expect(pick(["src/components/PageHeader.tsx"]).fallback).toHaveLength(1);
    expect(pick(["src/app/Shell.tsx"]).fallback).toHaveLength(1);
    expect(pick(["src/i18n/en/shell.ts"]).fallback).toHaveLength(1);
  });

  it("moving the phone's Add button again (the files of commit 8b12d3f, roadmap Q.21) would have run journal-links.spec.ts", () => {
    const q21 = ["src/app/Shell.tsx", "src/components/capture/CaptureButton.tsx", "src/index.css", "e2e/tabbar.spec.ts", "e2e/explore-vote.spec.ts"];
    const sel = pick(q21);
    expect(sel.fallback.length).toBeGreaterThan(0);
    expect(sel.core).toContain("e2e/journal-links.spec.ts");
  });
});
