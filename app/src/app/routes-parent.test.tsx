// @vitest-environment jsdom
/**
 * A way back from everywhere (roadmap U.3): every route of the trip app and of the portal is a top page or has a parent. This walks
 * the real route tables (app/router.tsx, portal/PortalApp.tsx) and asks the one source of each app (`backFor` in app/nav.ts,
 * `portalBackFor` in portal/back.ts). A route added without a parent fails here: give it one there, or make it a top page.
 */
import { isValidElement } from "react";
import { Navigate, type RouteObject } from "react-router";
import { describe, expect, it } from "vitest";
import { backFor, isTopPage } from "./nav";
import { routes } from "./router";
import { portalRoutes } from "@/portal/PortalApp";
import { PORTAL_PARENT, PORTAL_TOP_PAGES, portalBackFor } from "@/portal/back";

/** Sample values for a route's parameters, so a pattern becomes an address. */
const SAMPLE: Record<string, string> = { date: "2027-02-11", city: "lisbon", "*": "hotels" };

/** Every address a route table answers, with the redirects and the catch-all left out. */
function addresses(table: RouteObject[], base = ""): string[] {
  const out: string[] = [];
  for (const r of table) {
    if (isValidElement(r.element) && r.element.type === Navigate) continue;
    const here = r.index ? base || "/" : r.path === undefined ? base : r.path === "/" ? "/" : `${base.replace(/\/$/, "")}/${r.path}`;
    if (r.path === "*") continue;
    if (r.path !== undefined || r.index) {
      const path = here.replace(/:(\w+)/g, (_m, k: string) => SAMPLE[k] ?? "x").replace(/\/\*$/, `/${SAMPLE["*"]}`);
      out.push(path);
      // A splat route also answers its own base ("/plan/edit").
      if (here.endsWith("/*")) out.push(here.slice(0, -2));
    }
    if (r.children) out.push(...addresses(r.children, here));
  }
  return [...new Set(out)];
}

const MODES = ["planning", "final-week", "trip", "after"] as const;

describe("every trip route is a top page or has a parent", () => {
  const paths = addresses(routes);
  it("finds the route table's pages", () => {
    expect(paths).toContain("/bookings");
    expect(paths).toContain(`/itinerary/${SAMPLE.date}`);
    expect(paths.length).toBeGreaterThan(30);
  });
  for (const mode of MODES)
    it(`for a traveler, ${mode}`, () => {
      const orphans = paths.filter((p) => !isTopPage(p, false, mode) && !backFor(p, { isFamily: false, mode }));
      expect(orphans, "give these a parent in app/nav.ts backFor, or make them a top page (TOP_PAGES)").toEqual([]);
    });
  it("a parent is always a page of the app", () => {
    expect(paths).not.toHaveLength(0);
    for (const mode of MODES)
      for (const p of paths) {
        const back = backFor(p, { isFamily: false, mode });
        expect(!back || paths.includes(back.to), `${p} goes back to ${back?.to}`).toBe(true);
      }
  });
});

describe("every portal route is a top page or has a parent", () => {
  const paths = addresses(portalRoutes);
  it("finds the portal's pages", () => {
    expect(paths).toEqual(expect.arrayContaining(["/", "/admin", "/admin/catalogue", "/new"]));
  });
  it("each one", () => {
    const orphans = paths.filter((p) => !PORTAL_TOP_PAGES.includes(p) && !portalBackFor(p));
    expect(orphans, "give these a parent in portal/back.ts PORTAL_PARENT").toEqual([]);
  });
  it("Admin's pages go back to Admin; Admin and New trip to the trips page", () => {
    expect(portalBackFor("/admin/catalogue")).toEqual({ to: "/admin", label: "Admin" });
    expect(portalBackFor("/admin")).toEqual({ to: "/", label: "Your trips" });
    expect(portalBackFor("/new")).toEqual({ to: "/", label: "Your trips" });
    expect(portalBackFor("/")).toBeNull();
    for (const to of Object.values(PORTAL_PARENT)) expect(paths).toContain(to);
  });
});
