import { describe, expect, it } from "vitest";
import { noteLocation, settingsOrigin } from "@/lib/settings-origin";
import {
  ALL_NAV_ITEMS,
  backFor,
  canOpen,
  hubGroups,
  inSettingsArea,
  moreGroups,
  NAV,
  navLayoutFor,
  type NavViewer,
  parentHub,
  safeOrigin,
  SEARCH_NAV_ITEMS,
  sectionFor,
  SETTINGS_PAGES,
  SETTINGS_SECTIONS,
  settingsSectionOf,
  sidebarActive,
  tabFor,
  tabsFor,
  TRAVELER,
} from "./nav";

const MODES = ["planning", "final-week", "trip", "after"] as const;
type Mode = (typeof MODES)[number];
const OWNER: NavViewer = { isFamily: false, isOwner: true };
const FOLLOWER: NavViewer = { isFamily: true, isOwner: false };
const keys = (mode: Mode, family = false) => tabsFor(family, mode).map((t) => t.key);
const labels = (mode: Mode) => tabsFor(false, mode).map((t) => t.label);
const tos = (groups: ReturnType<typeof hubGroups>) => groups.flatMap((g) => g.items.map((i) => i.to));

describe("tabs by phase (F2)", () => {
  it("Home first, Days second, More last in every phase; only the two in the middle follow the trip", () => {
    expect(labels("planning")).toEqual(["Home", "Days", "Explore", "Prepare", "More"]);
    expect(keys("final-week")).toEqual(keys("planning"));
    expect(labels("trip")).toEqual(["Home", "Days", "Map", "Spend", "More"]);
    expect(labels("after")).toEqual(["Home", "Days", "Journal", "Spend", "More"]);
    for (const mode of MODES) {
      const t = tabsFor(false, mode);
      expect(t.length, mode).toBe(5);
      expect([t[0].to, t[1].to, t[4].to], mode).toEqual(["/", "/itinerary", "/more"]);
    }
  });
  it("family keep Now · Days · Journal · Map in their places; the Keepsake is added after the Map once the trip is over (F20)", () => {
    for (const mode of ["planning", "final-week", "trip"] as const) expect(keys(mode, true)).toEqual(["home", "itinerary", "journal", "map"]);
    expect(keys("after", true)).toEqual(["home", "itinerary", "journal", "map", "keepsake"]);
    expect(tabsFor(true, "trip")[0].label).toBe("Now");
  });
});

describe("which tab lights up (F5, F6)", () => {
  const tab = (path: string, mode: Mode, family = false) => tabFor(path, sectionFor(path), family, mode);
  it("a page lights its own tab, else the tab of the hub it is listed on, else More", () => {
    expect(tab("/spend", "trip")).toBe("spend");
    expect(tab("/itinerary/2026-11-13", "trip")).toBe("itinerary");
    expect(tab("/journal", "after")).toBe("journal");
    expect(tab("/prepare/tasks", "planning")).toBe("prepare");
    // A list under Explore lights Explore while Explore is a tab, and More once it is not.
    expect(tab("/hotels", "planning")).toBe("explore");
    expect(tab("/explore", "final-week")).toBe("explore");
    expect(tab("/hotels", "trip")).toBe("more");
    expect(tab("/map", "planning")).toBe("explore");
    expect(tab("/map", "trip")).toBe("map");
    // Trip, its pages and Past planning are reached from More in every phase.
    for (const mode of MODES) {
      expect(tab("/trip", mode), mode).toBe("more");
      expect(tab("/bookings", mode), mode).toBe("more");
      expect(tab("/backlog", mode), mode).toBe("more");
      expect(tab("/more", mode), mode).toBe("more");
    }
    expect(tab("/past-planning", "after")).toBe("more");
    expect(tab("/share", "planning")).toBe("home");
  });
  it("Settings, its four places and the trip's own pages light no tab, for a traveler in any phase and for family", () => {
    const area = ["/settings", ...SETTINGS_SECTIONS.map((s) => s.to), ...SETTINGS_PAGES.map((i) => i.to)];
    for (const path of area) {
      expect(inSettingsArea(path), path).toBe(true);
      for (const mode of MODES) for (const family of [false, true]) expect(tab(path, mode, family), `${path} ${mode} ${family ? "family" : "traveler"}`).toBe("");
    }
    expect(inSettingsArea("/settingsx")).toBe(false);
  });
  it("family: their own tabs, and nothing lit on a page that is not one of them", () => {
    expect(tab("/journal", "trip", true)).toBe("journal");
    expect(tab("/map", "trip", true)).toBe("map");
    expect(tab("/keepsake", "after", true)).toBe("keepsake");
    expect(tab("/itinerary/2027-02-11", "trip", true)).toBe("itinerary");
    expect(tab("/hotels", "trip", true)).toBe("");
  });
});

describe("the sidebar (F1, F4, F11, F13, F18)", () => {
  const rows = (mode: Mode, family = false) => navLayoutFor(family, mode).map((g) => g.items.map((i) => i.label));
  it("Home, Days and Documents, the phase's two shortcuts, then the hubs as rows of their own", () => {
    expect(rows("planning")).toEqual([["Home", "Days", "Documents"], ["Prepare", "Bookings"], ["Trip", "Explore"]]);
    expect(rows("final-week")).toEqual(rows("planning"));
    expect(rows("trip")).toEqual([["Home", "Days", "Documents"], ["Map", "Spend"], ["Trip", "Explore"]]);
    // After the trip Past planning is a row, and eight rows did not fit at 1280 by 720: Documents is then on Trip only.
    expect(rows("after")).toEqual([["Home", "Days"], ["Journal", "Spend"], ["Trip", "Explore", "Past planning"]]);
  });
  it("is at most seven rows in any phase (it held up to seventeen), with one way into Trip and no row that only drops an idea", () => {
    for (const mode of MODES) {
      const all = navLayoutFor(false, mode).flatMap((g) => g.items.map((i) => i.to));
      // e2e/routes.spec.ts checks they all fit at 1280 by 720.
      expect(all.length, mode).toBeLessThanOrEqual(7);
      expect(new Set(all).size, `${mode}: each address once`).toBe(all.length);
      expect(all.filter((to) => to === "/trip"), mode).toEqual(["/trip"]);
      expect(all, mode).not.toContain("/backlog");
    }
  });
  it("family get their tabs, in the tabs' order", () => {
    expect(rows("trip", true)).toEqual([["Now", "Days", "Journal", "Map"]]);
    expect(rows("after", true)).toEqual([["Now", "Days", "Journal", "Map", "Keepsake"]]);
  });
  it("lights a row for its page and the pages under it, and a hub for the pages listed on it (F5)", () => {
    const on = (path: string, mode: Mode, family = false) => sidebarActive(path, sectionFor(path), family, mode);
    expect(on("/", "planning")).toBe("/");
    expect(on("/itinerary/2027-02-11", "trip")).toBe("/itinerary");
    expect(on("/prepare/tasks", "planning")).toBe("/prepare");
    expect(on("/bookings", "planning")).toBe("/bookings");
    expect(on("/bookings", "trip")).toBe("/trip");
    expect(on("/backlog", "planning")).toBe("/trip");
    expect(on("/explore", "planning")).toBe("/explore");
    expect(on("/hotels", "planning")).toBe("/explore");
    expect(on("/map", "planning")).toBe("/explore");
    expect(on("/map", "trip")).toBe("/map");
    expect(on("/prepare", "trip")).toBe("/trip");
    expect(on("/prepare", "after")).toBe("/past-planning");
    expect(on("/plan/edit/hotels", "after")).toBe("/past-planning");
    expect(on("/journal", "after")).toBe("/journal");
    // Documents is a row before and on the trip, lit on the list and on a document; after it, Trip is lit.
    for (const mode of ["planning", "final-week", "trip"] as const) for (const path of ["/documents", "/documents/doc-1"]) expect(on(path, mode), `${path} ${mode}`).toBe("/documents");
    expect(on("/documents", "after")).toBe("/trip");
    expect(on("/more", "trip")).toBeNull();
    for (const path of ["/settings", "/settings/display", "/people", "/look"]) expect(on(path, "planning"), path).toBe("/settings");
    expect(on("/settings/account", "trip", true)).toBe("/settings");
    expect(on("/hotels", "trip", true)).toBeNull();
  });
});

describe("hubs (F3, F4, F13)", () => {
  it("Trip holds the Trip pages with Prepare at their end, and Together inside it", () => {
    const [trip, together, ...rest] = hubGroups("/trip", "planning");
    expect(trip.items.map((i) => i.to)).toEqual(["/bookings", "/documents", "/budget", "/spend", "/journal", "/decisions", "/prepare"]);
    expect(trip.label).toBeUndefined();
    expect(together).toMatchObject({ key: "collaborate", label: "Together", anchor: "together" });
    expect(together.items.map((i) => i.to)).toEqual(["/backlog", "/approvals", "/plan/edit"]);
    expect(rest).toEqual([]);
  });
  it("after the trip the planning pages are one row on Trip, Past planning, which lists them", () => {
    const groups = hubGroups("/trip", "after");
    expect(tos(groups)).toEqual(["/bookings", "/documents", "/budget", "/spend", "/journal", "/keepsake", "/decisions", "/past-planning"]);
    expect(groups.at(-1)!.items[0].label).toBe("Past planning");
    expect(tos(hubGroups("/past-planning", "after"))).toEqual(["/prepare", "/backlog", "/approvals", "/plan/edit"]);
  });
  it("Explore lists its nine pages, in one order in every phase", () => {
    for (const mode of MODES) expect(tos(hubGroups("/explore", mode)), mode).toEqual(["/map", "/destinations", "/hotels", "/food", "/experiences", "/shopping", "/transport", "/culture", "/sources"]);
  });
  it("More is a short index in one order: Bookings, Documents, the hubs, Settings (it unfolded sixteen pages)", () => {
    expect(tos(moreGroups("planning"))).toEqual(["/bookings", "/documents", "/trip", "/explore", "/settings"]);
    expect(tos(moreGroups("trip"))).toEqual(["/bookings", "/documents", "/trip", "/explore", "/settings"]);
    expect(tos(moreGroups("after"))).toEqual(["/bookings", "/documents", "/trip", "/explore", "/past-planning", "/settings"]);
  });
  it("More shows Approvals only while something there waits for this person's answer", () => {
    expect(tos(moreGroups("planning", TRAVELER, 0))).not.toContain("/approvals");
    expect(tos(moreGroups("planning", TRAVELER, 2)).slice(0, 3)).toEqual(["/bookings", "/documents", "/approvals"]);
    expect(tos(moreGroups("after", TRAVELER, 1)).slice(0, 3)).toEqual(["/bookings", "/documents", "/approvals"]);
  });
  it("Documents (roadmap F.7) is offered to travelers and owners in every phase, and never to a follower", () => {
    for (const mode of MODES) {
      for (const viewer of [TRAVELER, OWNER]) {
        expect(tos(moreGroups(mode, viewer)), `More ${mode}`).toContain("/documents");
        expect(tos(hubGroups("/trip", mode, viewer)), `Trip ${mode}`).toContain("/documents");
        expect(SEARCH_NAV_ITEMS.filter((i) => canOpen(i, viewer, mode)).map((i) => i.to), `search ${mode}`).toContain("/documents");
      }
      expect(navLayoutFor(false, mode)[0].items.map((i) => i.to), `sidebar ${mode}`).toEqual(mode === "after" ? ["/", "/itinerary"] : ["/", "/itinerary", "/documents"]);
      // A follower: not in More, not on a hub, not in search, not in their sidebar or tabs.
      expect(tos(moreGroups(mode, FOLLOWER)), `follower More ${mode}`).not.toContain("/documents");
      expect(tos(hubGroups("/trip", mode, FOLLOWER)), `follower Trip ${mode}`).not.toContain("/documents");
      expect(SEARCH_NAV_ITEMS.filter((i) => canOpen(i, FOLLOWER, mode)).map((i) => i.to), `follower search ${mode}`).not.toContain("/documents");
      expect(navLayoutFor(true, mode).flatMap((g) => g.items.map((i) => i.to)), `follower sidebar ${mode}`).not.toContain("/documents");
      expect(tabsFor(true, mode).map((x) => x.to), `follower tabs ${mode}`).not.toContain("/documents");
      // The five phone tabs do not change (decided 2026-12-07): Documents lights More.
      expect(tabsFor(false, mode).map((x) => x.to), `tabs ${mode}`).not.toContain("/documents");
      expect(tabFor("/documents", sectionFor("/documents"), false, mode), mode).toBe("more");
    }
  });
  it("every page a traveler can open is on a hub, a tab, or Settings' This trip, in every phase: nothing is unreachable", () => {
    for (const mode of MODES) {
      const reachable = new Set([
        ...tabsFor(false, mode).map((t) => t.to),
        ...["/trip", "/explore", "/past-planning", "/more"].flatMap((hub) => tos(hubGroups(hub, mode, OWNER))),
        ...SETTINGS_PAGES.map((i) => i.to),
      ]);
      const openable = ALL_NAV_ITEMS.filter((x) => canOpen(x, OWNER, mode));
      expect(openable).not.toHaveLength(0);
      for (const i of openable) expect(reachable.has(i.to), `${i.to} (${mode})`).toBe(true);
      // And every hub row leads somewhere the More index or a tab reaches: no hub is an island.
      for (const hub of ["/trip", "/explore", ...(mode === "after" ? ["/past-planning"] : [])]) expect([...tos(moreGroups(mode)), ...tabsFor(false, mode).map((t) => t.to)], `${hub} (${mode})`).toContain(hub);
    }
  });
});

describe("one rule for who is offered a destination (F7, F8)", () => {
  const offered = (viewer: NavViewer, mode: Mode = "planning") => SEARCH_NAV_ITEMS.filter((i) => canOpen(i, viewer, mode)).map((i) => i.to);
  it("a follower is offered only what a follower can open: never Hotels, a hub, or This trip", () => {
    expect(offered(FOLLOWER, "trip")).toEqual(["/", "/itinerary", "/journal", "/map", "/settings", "/settings/display", "/settings/notifications", "/settings/account"]);
    expect(offered(FOLLOWER, "after")).toContain("/keepsake");
    expect(tos(hubGroups("/explore", "trip", FOLLOWER))).toEqual(["/map"]);
  });
  it("the pages closed to followers in the route table are the ones marked travelers only", () => {
    const open = NAV.flatMap((s) => s.items).filter((i) => !i.travelersOnly).map((i) => i.to);
    // app/router.tsx: these five are `page` or `byRole`; every other nav page is `travelersPage` or `deepLinkPage`.
    expect(open).toEqual(["/", "/itinerary", "/journal", "/keepsake", "/map"]);
  });
  it("a traveler is not offered the owners' Trip look; an owner is; People, History and the profile stay open to travelers", () => {
    expect(offered(TRAVELER)).not.toContain("/look");
    expect(offered(OWNER)).toContain("/look");
    for (const to of ["/people", "/history", "/profile", "/settings/trip", "/backlog", "/plan/edit"]) expect(offered(TRAVELER), to).toContain(to);
    expect(SETTINGS_PAGES.filter((i) => i.ownersOnly).map((i) => i.to)).toEqual(["/look"]);
  });
  it("the Keepsake and Past planning are offered only once the trip is over", () => {
    for (const mode of ["planning", "final-week", "trip"] as const) {
      expect(offered(OWNER, mode), mode).not.toContain("/keepsake");
      expect(offered(OWNER, mode), mode).not.toContain("/past-planning");
    }
    expect(offered(OWNER, "after")).toEqual(expect.arrayContaining(["/keepsake", "/past-planning"]));
  });
  it("where nothing can be changed (an archived trip) Edit plan and Notifications are not offered; what can be read still is", () => {
    const archived: NavViewer = { isFamily: false, isOwner: true, readOnly: true, noNotifications: true };
    const got = offered(archived, "after");
    expect(got).not.toContain("/plan/edit");
    expect(got).not.toContain("/settings/notifications");
    expect(got).toEqual(expect.arrayContaining(["/bookings", "/spend", "/journal", "/backlog", "/approvals", "/prepare", "/keepsake"]));
    expect(tos(hubGroups("/past-planning", "after", archived))).toEqual(["/prepare", "/backlog", "/approvals"]);
  });
  it("search finds every page, the hubs and each of Settings' places by its own name", () => {
    const found = SEARCH_NAV_ITEMS.map((i) => i.to);
    for (const to of [...ALL_NAV_ITEMS.map((i) => i.to), "/trip", "/explore", "/past-planning", ...SETTINGS_SECTIONS.map((s) => s.to)]) expect(found).toContain(to);
    expect(new Set(found).size).toBe(found.length);
    expect(SEARCH_NAV_ITEMS.find((i) => i.to === "/settings/notifications")?.label).toBe("Notifications");
  });
});

describe("Back", () => {
  const ctx = { isFamily: false, mode: "planning" as const };
  it("comes from the route table", () => {
    expect(backFor("/destinations/lisbon", ctx)).toMatchObject({ to: "/destinations", label: "Destinations" });
    expect(backFor("/prepare/tasks", ctx)).toMatchObject({ to: "/prepare", label: "Prepare" });
    expect(backFor("/itinerary/2026-11-13", ctx)).toMatchObject({ to: "/itinerary", inPage: true });
    expect(backFor("/food/michelin-guide", { ...ctx, page: { group: "food", slug: "food/michelin-guide" } })).toMatchObject({ to: "/food", label: "Food" });
    expect(backFor("/prepare/money", { ...ctx, page: { group: "prepare", slug: "prepare/money", topic: "money" } })).toMatchObject({ to: "/prepare", inPage: true });
  });
  it("a listed page goes back to the hub it is listed on, the same on a phone and a laptop", () => {
    for (const wide of [false, true]) {
      expect(backFor("/budget", { ...ctx, wide })).toEqual({ to: "/trip", label: "Trip" });
      expect(backFor("/food", { ...ctx, wide })).toEqual({ to: "/explore", label: "Explore" });
      expect(backFor("/food", { ...ctx, mode: "after", wide })).toEqual({ to: "/explore", label: "Explore" });
      expect(backFor("/backlog", { ...ctx, mode: "after", wide })).toEqual({ to: "/past-planning", label: "Past planning" });
      expect(backFor("/backlog", { ...ctx, mode: "trip", wide })).toEqual({ to: "/trip", label: "Trip" });
    }
    expect(backFor("/bookings", { ...ctx, isFamily: true })).toBeNull();
    expect(backFor("/", ctx)).toBeNull();
  });
  it("a page the person's own bar shows has nothing above it: a phone tab, a sidebar row", () => {
    expect(backFor("/spend", { ...ctx, mode: "trip" })).toBeNull();
    expect(backFor("/prepare", ctx)).toBeNull();
    expect(backFor("/prepare", { ...ctx, wide: true })).toBeNull();
    expect(backFor("/prepare", { ...ctx, mode: "trip" })).toEqual({ to: "/trip", label: "Trip" });
    // Bookings is a sidebar row before the trip, and under Trip on a phone.
    expect(backFor("/bookings", { ...ctx, wide: true })).toBeNull();
    expect(backFor("/bookings", ctx)).toEqual({ to: "/trip", label: "Trip" });
    // Documents: on a phone, the Trip hub it is listed on; on a laptop a sidebar row. A document places its own Back.
    for (const mode of MODES) {
      expect(backFor("/documents", { ...ctx, mode }), mode).toEqual({ to: "/trip", label: "Trip" });
      expect(backFor("/documents", { ...ctx, mode, wide: true }), mode).toEqual(mode === "after" ? { to: "/trip", label: "Trip" } : null);
    }
    expect(backFor("/documents/doc-1", ctx)).toEqual({ to: "/documents", label: "Documents", inPage: true });
  });
  it("a hub that is not a tab goes back to More on a phone; on a laptop it is a sidebar row", () => {
    expect(backFor("/trip", ctx)).toEqual({ to: "/more", label: "More" });
    expect(backFor("/explore", ctx)).toBeNull();
    expect(backFor("/explore", { ...ctx, mode: "trip" })).toEqual({ to: "/more", label: "More" });
    expect(backFor("/past-planning", { ...ctx, mode: "after" })).toEqual({ to: "/more", label: "More" });
    for (const hub of ["/trip", "/explore", "/past-planning"]) expect(backFor(hub, { ...ctx, mode: "after", wide: true }), hub).toBeNull();
  });
  it("Back never loops: following it from any page ends at a page with nothing above it, without More on a laptop", () => {
    for (const mode of MODES)
      for (const wide of [false, true])
        for (const start of [...ALL_NAV_ITEMS.map((i) => i.to), "/trip", "/explore", "/past-planning", "/more", ...SETTINGS_SECTIONS.map((s) => s.to)]) {
          const seen = new Set<string>();
          let at: string | undefined = start;
          while (at) {
            expect(seen.has(at), `${start} (${mode}, ${wide ? "laptop" : "phone"}) loops at ${at}`).toBe(false);
            seen.add(at);
            const back = backFor(at, { ...ctx, mode, wide });
            expect(wide && back ? back.to : "", `${start} (${mode}, laptop)`).not.toBe("/more");
            at = back?.to;
          }
        }
  });
});

describe("Settings (roadmap U.4, D.16)", () => {
  const MOVED = ["/people", "/look", "/profile", "/history"];
  it("the trip's own pages are on no hub, no More and no sidebar, in every phase", () => {
    for (const mode of MODES) {
      const listed = [...navLayoutFor(false, mode).flatMap((g) => g.items.map((i) => i.to)), ...["/trip", "/explore", "/past-planning", "/more"].flatMap((hub) => tos(hubGroups(hub, mode, OWNER)))];
      for (const to of MOVED) expect(listed, `${to} (${mode})`).not.toContain(to);
    }
  });
  it("Settings lists them under This trip, and their Back goes there", () => {
    expect(SETTINGS_PAGES.map((i) => i.to)).toEqual(MOVED);
    for (const to of MOVED)
      for (const mode of ["planning", "trip"] as const) for (const wide of [false, true]) expect(backFor(to, { isFamily: false, mode, wide })).toEqual({ to: "/settings/trip", label: "This trip" });
  });
  it("Settings' four places have addresses of their own; on a phone their Back is Settings, on a laptop (the list is beside them) Settings' own way back", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.to)).toEqual(["/settings/display", "/settings/notifications", "/settings/trip", "/settings/account"]);
    for (const s of SETTINGS_SECTIONS) {
      expect(settingsSectionOf(s.to)).toBe(s.id);
      for (const isFamily of [false, true]) {
        expect(backFor(s.to, { isFamily, mode: "trip" })).toEqual({ to: "/settings", label: "Settings" });
        expect(backFor(s.to, { isFamily, mode: "trip", wide: true })).toEqual({ to: "/", label: "Home" });
      }
    }
    expect(settingsSectionOf("/settings")).toBeUndefined();
    expect(settingsSectionOf("/settings/nowhere")).toBeUndefined();
    // Only the trip's part is the travelers' alone.
    expect(SETTINGS_SECTIONS.filter((s) => s.travelersOnly).map((s) => s.id)).toEqual(["trip"]);
  });
  it("on a direct visit Settings goes back to Home, for a traveler in any phase and for a follower (roadmap D.14, O-F25)", () => {
    for (const mode of ["planning", "trip", "after"] as const) expect(backFor("/settings", { isFamily: false, mode })).toEqual({ to: "/", label: "Home" });
    expect(backFor("/settings", { isFamily: true, mode: "trip" })).toEqual({ to: "/", label: "Home" });
  });
});

describe("leaving Settings returns to where the person was (F17)", () => {
  const ctx = { isFamily: false, mode: "trip" as const };
  it("goes back to the page, its filters and its #hash, named by the page; the page keeps its reading place", () => {
    expect(backFor("/settings", { ...ctx, origin: "/itinerary/2027-02-11?view=map#stop-3" })).toEqual({ to: "/itinerary/2027-02-11?view=map#stop-3", label: "Days", restore: true });
    expect(backFor("/settings", { ...ctx, origin: "/spend?who=me" })).toEqual({ to: "/spend?who=me", label: "Spend", restore: true });
    expect(backFor("/settings", { ...ctx, origin: "/more" })).toEqual({ to: "/more", label: "More", restore: true });
    expect(backFor("/settings", { ...ctx, origin: "/prepare/apps" })).toMatchObject({ label: "Prepare" });
    expect(backFor("/settings", { ...ctx, isFamily: true, origin: "/journal" })).toEqual({ to: "/journal", label: "Journal", restore: true });
    // A laptop has the list beside the open place: that place's way back is Settings' own.
    expect(backFor("/settings/display", { ...ctx, wide: true, origin: "/itinerary/2027-02-11" })).toMatchObject({ to: "/itinerary/2027-02-11", label: "Days" });
    // On a phone a place goes back to Settings' list first: the hierarchy stays.
    expect(backFor("/settings/display", { ...ctx, origin: "/itinerary/2027-02-11" })).toEqual({ to: "/settings", label: "Settings" });
  });
  it("never leaves the app and never loops: an address outside it, or inside Settings, is refused and Back goes Home", () => {
    for (const bad of ["https://elsewhere.example/x", "//elsewhere.example/x", "/\\elsewhere.example", "javascript:alert(1)", "elsewhere", "", "/settings", "/settings/display", "/people", "/look?x=1", "/\u0000x"]) {
      expect(safeOrigin(bad), bad).toBeUndefined();
      expect(backFor("/settings", { ...ctx, origin: bad }), bad).toEqual({ to: "/", label: "Home" });
    }
    expect(safeOrigin("/itinerary/2027-02-11#stop-3")).toBe("/itinerary/2027-02-11#stop-3");
    expect(backFor("/settings", { ...ctx, origin: "/" })).toEqual({ to: "/", label: "Home" });
  });
  it("the origin is the last page outside the Settings area: moving about inside Settings never replaces it", () => {
    expect(settingsOrigin()).toBeNull();
    noteLocation({ pathname: "/settings", search: "", hash: "" });
    expect(settingsOrigin()).toBeNull();
    noteLocation({ pathname: "/itinerary/2027-02-11", search: "?view=map", hash: "#stop-3" });
    for (const pathname of ["/settings", "/settings/trip", "/people", "/settings/trip", "/settings"]) noteLocation({ pathname, search: "", hash: "" });
    expect(settingsOrigin()).toBe("/itinerary/2027-02-11?view=map#stop-3");
  });
});

describe("where a page belongs", () => {
  it("parentHub: Explore's lists under Explore, the planning pages under Past planning once the trip is over, the rest under Trip", () => {
    expect(parentHub("/hotels", "explore", "planning")).toBe("/explore");
    expect(parentHub("/bookings", "trip", "after")).toBe("/trip");
    expect(parentHub("/approvals", "collaborate", "trip")).toBe("/trip");
    expect(parentHub("/approvals", "collaborate", "after")).toBe("/past-planning");
    for (const path of ["/", "/itinerary", "/itinerary/2027-02-11", "/trip", "/explore", "/more", "/settings", "/settings/trip", "/people"]) expect(parentHub(path, sectionFor(path), "trip"), path).toBeNull();
  });
});
