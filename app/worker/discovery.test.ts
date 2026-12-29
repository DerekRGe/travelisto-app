/**
 * Discovery (decided 2026-12-10, worker/discovery.ts): when a trip's sites to search are due a look, the rules a found option must pass
 * before and after it is written, what a run's report records, and the routine's memory of the pages it has read.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { DISCOVER_PAGES_PER_SOURCE, DISCOVER_RUN_CAP, DISCOVER_SOURCE_CAP } from "../src/shared/discovery";
import type { PlanSource } from "../src/shared/plan/source";
import { PROFILE_KEY } from "../src/shared/trip-profile";
import { createHarness, type Harness } from "./test-harness";
import { tripTriageState, waitingWork } from "./triage";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" }; // owner
const BLAIR = { as: "blair@example.com" }; // traveler
const TRIAGE = { triage: true };
const GUIDE = "https://guide.example.org/eat";
const LISTINGS = "https://listings.example.com";
const HOUR = 3_600_000;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  for (const t of ["discovery_runs", "discovery_items", "discovery_pages"]) await h.tripDb.prepare(`DELETE FROM ${t}`).run();
  await h.tripDb.prepare("DELETE FROM meta WHERE key IN (?, 'discover_done_at', 'discover_tried_at', 'discover_dirty_at', 'discover_done_rev', 'discover_tried_rev', 'discover_seq', 'triage_lock')").bind(PROFILE_KEY).run();
  const seeded = await h.call("PUT", "/api/plan/source", fixture, ALEX);
  expect(seeded.status, seeded.text).toBe(200);
});
afterEach(() => {
  vi.useRealTimers();
});

const sites = (sources: unknown[]) => h.call("PUT", "/api/trip/profile", { sources }, ALEX);
const twoSites = () =>
  sites([
    { url: GUIDE, label: "The city guide", kinds: ["food"] },
    { url: LISTINGS, kinds: ["food", "things", "shops"] },
  ]);
const brief = async () => (await h.call("GET", "/api/triage/discover", undefined, TRIAGE)).json;
const check = async (candidates: unknown[]) => (await h.call("POST", "/api/triage/discover/check", { candidates }, TRIAGE)).json.verdicts as { name: string; ok: boolean; why?: string; detail?: string }[];
/** A report as a run sends it: with the list of sites it was given (the brief's `revision`), unless the test says which. */
const report = async (body: { revision?: string; looked?: unknown[]; added?: unknown[] }) => h.call("POST", "/api/triage/discover", { revision: body.revision ?? (await brief()).revision, ...body }, TRIAGE);
const count = async (table: string) => (await h.tripDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const draftRow = (id: string) => h.tripDb.prepare("SELECT kind, status, data FROM plan_items WHERE id=?").bind(id).first<{ kind: string; status: string; data: string }>();
const generation = async () => (await h.call("GET", "/api/triage/plan/draft", undefined, TRIAGE)).json.generation as string;

/** A found option as a report carries it: the row the Worker is to write, and the page it was found on. */
function found(id: string, page: string, over: { kind?: string; data?: Record<string, string> } = {}) {
  const kind = over.kind ?? "restaurant";
  const base: Record<string, string> = { id, city: "lisbon", name_en: `Found ${id}`, source_type: "blog", added_on: "2026-12-03" };
  const extra: Record<string, string> = kind === "restaurant" ? { tier: "local" } : kind === "experience" ? { kind: "show" } : kind === "shop" ? { kind: "market" } : {};
  return { kind, page, data: { ...base, ...extra, ...over.data } };
}
const candidate = (over: Record<string, string> = {}) => ({ kind: "restaurant", name: "Corner Noodles", city: "lisbon", page: `${GUIDE}/corner-noodles`, source: GUIDE, ...over });

describe("when the trip's sites are due a look", () => {
  it("never with no sites; at once when an owner lists some, and the trip shows it as waiting work", async () => {
    expect(await brief()).toMatchObject({ due: false, reason: "no_sources", sources: [], looked: {} });
    expect((await h.inTrip(() => waitingWork())).counts.discover).toBe(0);

    expect((await twoSites()).status).toBe(200);
    const b = await brief();
    expect(b).toMatchObject({ due: true, reason: "first", last_done_at: null, dates: { start: "2027-01-29", end: "2027-02-25" }, caps: { per_run: DISCOVER_RUN_CAP, per_source: DISCOVER_SOURCE_CAP } });
    expect(b.sources.map((s: { url: string }) => s.url)).toEqual([GUIDE, LISTINGS]); // the owner's order
    expect((await h.inTrip(() => waitingWork())).counts.discover).toBe(1);
    Object.assign(h.env, { ROUTINE_FIRE_URL: "https://routine.example.org/fire", ROUTINE_FIRE_TOKEN: "t" });
    expect(await h.inTrip(() => tripTriageState(h.env))).toBe("due");
    // Saving the list marked it as changed, for the routine.
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='discover_dirty_at'").first()).not.toBeNull();
  });

  it("once reported, not again for a day; then daily, and sooner when an owner changes the list", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    await twoSites();
    expect((await report({ looked: [{ url: `${GUIDE}/new-openings`, source: GUIDE }], added: [] })).json).toMatchObject({ looked: 1, added: 0 });
    expect(await brief()).toMatchObject({ due: false, reason: "not_due", last_done_at: "2026-12-03T12:00:00.000Z", looked: { [GUIDE]: [`${GUIDE}/new-openings`] } });
    expect((await h.inTrip(() => waitingWork())).counts.discover).toBe(0);

    vi.setSystemTime(new Date("2026-12-04T11:59:00Z"));
    expect((await brief()).due).toBe(false);
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    expect(await brief()).toMatchObject({ due: true, reason: "daily" });

    // Looked through again; an hour later an owner adds a site. Once the list has been left alone for two minutes, it is due.
    await report({ looked: [], added: [] });
    vi.setSystemTime(new Date("2026-12-04T13:00:00Z"));
    await sites([{ url: GUIDE, kinds: ["food"] }, { url: LISTINGS }, { url: "https://whats-on.example.org" }]);
    expect((await brief()).reason).toBe("not_due");
    vi.setSystemTime(new Date("2026-12-04T13:02:00Z"));
    expect(await brief()).toMatchObject({ due: true, reason: "sources_changed" });
    // Saving the profile with the same list is not a change.
    await report({ looked: [], added: [] });
    vi.setSystemTime(new Date("2026-12-04T14:00:00Z"));
    await sites([{ url: GUIDE, kinds: ["food"] }, { url: LISTINGS }, { url: "https://whats-on.example.org" }]);
    vi.setSystemTime(new Date("2026-12-04T14:10:00Z"));
    expect((await brief()).due).toBe(false);
  });

  it("a run that lets go without looking is not started again for a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    await twoSites();
    expect((await h.call("POST", "/api/triage/lock", { run: "run-1" }, TRIAGE)).status).toBe(200);
    expect((await brief()).due).toBe(true); // still due while the run works
    expect((await h.call("POST", "/api/triage/unlock", { run: "run-1" }, TRIAGE)).status).toBe(200);
    expect(await brief()).toMatchObject({ due: false, reason: "not_due", last_done_at: null });
    vi.setSystemTime(new Date("2026-12-04T12:00:01Z"));
    expect((await brief()).due).toBe(true);
  });

  it("a run that fails leaves the sites due: its work stays waiting, so the next claim still looks (#121)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    await twoSites();
    expect((await h.call("POST", "/api/triage/lock", { run: "run-1" }, TRIAGE)).status).toBe(200);
    expect((await h.call("POST", "/api/triage/unlock", { run: "run-1", failed: true }, TRIAGE)).status).toBe(200);
    expect((await brief()).due).toBe(true);
  });

  it("never after the trip", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-02-27T12:00:00Z"));
    await twoSites();
    expect(await brief()).toMatchObject({ due: false, reason: "trip_over" });
  });

  it("is the routine's to ask: a traveler's session is not let in", async () => {
    expect((await h.call("GET", "/api/triage/discover", undefined, BLAIR)).status).toBe(401);
    expect((await h.call("POST", "/api/triage/discover", { looked: [], added: [] }, ALEX)).status).toBe(401);
    expect(await count("discovery_runs")).toBe(0);
  });
});

describe("the check before a row is written", () => {
  beforeEach(async () => {
    await twoSites();
  });

  it("accepts a new place on a page of one of the trip's sites", async () => {
    expect(await check([candidate()])).toEqual([{ name: "Corner Noodles", ok: true }]);
    expect(await check([candidate({ page: "https://www.guide.example.org/eat/x" })])).toMatchObject([{ ok: true }]);
  });

  it("skips what the plan already has under that name and place, however it is written, and the same candidate twice", async () => {
    // The fixture's plan has "Grelhados do Largo" in lisbon.
    expect(await check([candidate({ name: "  grelhados DO-largo " })])).toMatchObject([{ ok: false, why: "duplicate", detail: expect.stringContaining("lx-fish-grill") }]);
    expect(await check([candidate({ name: "Grelhados do Lárgo", city: "Lisbon" })])).toMatchObject([{ ok: false, why: "duplicate" }]);
    expect(await check([candidate({ name: "Grelhados do Largo at the Old Quay" })])).toMatchObject([{ ok: false, why: "duplicate", detail: expect.stringContaining("lx-fish-grill") }]);
    // The same name somewhere else, or as another kind of thing, is another option.
    expect(await check([candidate({ name: "Grelhados do Largo", city: "sintra" })])).toMatchObject([{ ok: true }]);
    expect(await check([candidate(), candidate({ page: `${GUIDE}/again` })])).toMatchObject([{ ok: true }, { ok: false, why: "duplicate" }]);
    // A rejected option is still in the plan: it is never added again.
    await h.tripDb.prepare("UPDATE plan_items SET status='rejected' WHERE id='lx-fish-grill'").run();
    expect(await check([candidate({ name: "Grelhados do Largo" })])).toMatchObject([{ ok: false, why: "duplicate" }]);
  });

  it("skips an event dated outside the trip, a page on another site, a site the owner did not list, and a list the site is not for", async () => {
    const show = { kind: "experience", name: "Harbour lights", source: LISTINGS, page: `${LISTINGS}/harbour-lights` };
    expect(await check([candidate({ ...show, date: "2027-02-11" })])).toMatchObject([{ ok: true }]);
    expect(await check([candidate({ ...show, date: "2027-02-26" })])).toMatchObject([{ ok: false, why: "outside_dates" }]);
    expect(await check([candidate({ ...show, date: "2026-12-17" })])).toMatchObject([{ ok: false, why: "outside_dates" }]);
    expect(await check([candidate({ page: "https://elsewhere.example.com/corner-noodles" })])).toMatchObject([{ ok: false, why: "wrong_site" }]);
    expect(await check([candidate({ page: "https://notguide.example.org/eat/x" })])).toMatchObject([{ ok: false, why: "wrong_site" }]);
    expect(await check([candidate({ source: "https://elsewhere.example.com", page: "https://elsewhere.example.com/x" })])).toMatchObject([{ ok: false, why: "unknown_source" }]);
    // The guide was given for food only.
    expect(await check([candidate({ kind: "hotel", name: "Quay Inn" })])).toMatchObject([{ ok: false, why: "kind_not_wanted" }]);
    expect(await check([candidate({ kind: "experience", name: "Quay walk" })])).toMatchObject([{ ok: false, why: "kind_not_wanted" }]);
    // Never a page that is not a public https address.
    expect((await h.call("POST", "/api/triage/discover/check", { candidates: [candidate({ page: "http://127.0.0.1/x" })] }, TRIAGE)).status).toBe(400);
  });

  it("stops at a handful: so many from one site, so many in a run", async () => {
    const many = (source: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => candidate({ name: `Place ${new URL(source).hostname} ${from + i}`, source, page: `${source}/p${from + i}` }));
    const fromGuide = await check(many(GUIDE, DISCOVER_SOURCE_CAP + 1));
    expect(fromGuide.map((v) => v.ok)).toEqual([...Array(DISCOVER_SOURCE_CAP).fill(true), false]);
    expect(fromGuide.at(-1)).toMatchObject({ why: "source_cap" });
    // With enough sites, the run's own limit is what stops it.
    const urls = [GUIDE, LISTINGS, "https://a.example.org", "https://b.example.org"];
    await sites(urls.map((url) => ({ url, kinds: ["food"] })));
    const all = await check(urls.flatMap((u) => many(u, DISCOVER_SOURCE_CAP)));
    expect(all.filter((v) => v.ok)).toHaveLength(DISCOVER_RUN_CAP);
    expect(all.filter((v) => !v.ok).every((v) => v.why === "run_cap")).toBe(true);
  });
});

describe("a run's report", () => {
  beforeEach(async () => {
    await twoSites();
  });
  const PAGE = `${GUIDE}/new-openings`;
  const refused = async (body: { revision?: string; looked?: unknown[]; added?: unknown[] }) => {
    const r = await report(body);
    expect(r.status, r.text).toBe(400);
    return r.json as { code: string; problems: string[]; error: string };
  };

  it("writes each found option to the draft and records the run, the option's site and page, and every page read; nothing a page says", async () => {
    const r = await report({
      looked: [
        { url: PAGE, source: GUIDE },
        { url: `${LISTINGS}/harbour-lights#tickets`, source: LISTINGS },
        { url: `${LISTINGS}/closed-page`, source: LISTINGS },
      ],
      added: [found("corner-noodles", PAGE), found("harbour-lights", `${LISTINGS}/harbour-lights`, { kind: "experience", data: { date: "2027-02-11" } })],
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json).toMatchObject({ looked: 3, added: 2, ids: ["corner-noodles", "harbour-lights"] });
    // The rows are the plan's own, checked by its schema, with what marks them as found set by the Worker; each has its line in the change log.
    const row = await draftRow("corner-noodles");
    expect(row).toMatchObject({ kind: "restaurant", status: "suggested" });
    expect(JSON.parse(row!.data)).toMatchObject({ id: "corner-noodles", name_en: "Found corner-noodles", status: "suggested", suggested_by: "triage", source_url: PAGE });
    expect(await h.tripDb.prepare("SELECT by_id, action FROM plan_changes WHERE row_id='harbour-lights'").first()).toEqual({ by_id: "triage", action: "add" });
    const items = (await h.tripDb.prepare("SELECT item_id, run_id, kind, source_url, page_url FROM discovery_items ORDER BY item_id").all()).results;
    expect(items).toEqual([
      { item_id: "corner-noodles", run_id: r.json.run, kind: "restaurant", source_url: GUIDE, page_url: PAGE },
      { item_id: "harbour-lights", run_id: r.json.run, kind: "experience", source_url: LISTINGS, page_url: `${LISTINGS}/harbour-lights` },
    ]);
    expect(await h.tripDb.prepare("SELECT looked, added FROM discovery_runs WHERE id=?").bind(r.json.run).first()).toEqual({ looked: 3, added: 2 });
    // The memory, by site: the next run does not open these again.
    const b = await brief();
    expect(b.looked[GUIDE]).toEqual([PAGE]);
    expect([...b.looked[LISTINGS]].sort()).toEqual([`${LISTINGS}/closed-page`, `${LISTINGS}/harbour-lights`]);
    // The same report again (its answer was lost) adds nothing twice, and its count is of the rows it stored: none.
    const before = await generation();
    const again = await report({ looked: [], added: [found("corner-noodles", PAGE)] });
    expect(again.json).toMatchObject({ added: 0, ids: [] });
    expect(await h.tripDb.prepare("SELECT added FROM discovery_runs WHERE id=?").bind(again.json.run).first()).toEqual({ added: 0 });
    expect(await count("discovery_items")).toBe(2);
    expect(await generation()).toBe(before);
  });

  it("is refused whole, and leaves nothing in the draft, when one option breaks a rule beside ones that do not", async () => {
    const before = await generation();
    const dup = await refused({ looked: [{ url: PAGE, source: GUIDE }], added: [found("corner-noodles", PAGE), found("fish-shack-again", PAGE, { data: { name_en: "Grelhados do Largo" } })] });
    expect(dup).toMatchObject({ code: "duplicate", problems: [expect.stringMatching(/^fish-shack-again: the plan already has it as lx-fish-grill$/)] });
    expect(dup.error).toContain("no option was added");
    // Neither the refused option nor the good one beside it reached the draft: there is nothing a publish could take.
    expect(await draftRow("corner-noodles")).toBeNull();
    expect(await draftRow("fish-shack-again")).toBeNull();
    expect(await generation()).toBe(before);
    expect(await count("discovery_items")).toBe(0);
    expect(await count("discovery_pages")).toBe(0);
    expect(await count("discovery_runs")).toBe(0);
    expect((await brief()).due).toBe(true); // a refused report is not a look
  });

  it("takes coordinates and a price sent as JSON numbers, and records them as the text a CSV holds; a flag is refused naming the item and field", async () => {
    const looked = [{ url: PAGE, source: GUIDE }];
    const numeric = (id: string, extra: Record<string, unknown>) => {
      const row = found(id, PAGE);
      return { ...row, data: { ...row.data, ...extra } };
    };
    const bad = await refused({ looked, added: [numeric("corner-noodles", { lat: true })] });
    expect(bad).toMatchObject({ code: "invalid_row", problems: [expect.stringMatching(/^corner-noodles: .*lat/)] });
    expect(await draftRow("corner-noodles")).toBeNull();
    expect(await count("discovery_pages")).toBe(0);
    const ok = await report({ looked, added: [numeric("corner-noodles", { lat: -37.8, lng: 144.95, price_local_pp: 23.5 })] });
    expect(ok.status).toBe(200);
    expect(JSON.parse((await draftRow("corner-noodles"))!.data)).toMatchObject({ lat: "-37.8", lng: "144.95", price_local_pp: "23.5" });
    expect(await count("discovery_pages")).toBe(1);
  });

  it("is refused when an option is not a new suggested row for a page that was read on one of the trip's sites", async () => {
    const looked = [{ url: PAGE, source: GUIDE }];
    // An id the draft already uses, whoever wrote that row; no id; one id twice.
    expect(await refused({ looked, added: [found("lx-fish-grill", PAGE, { data: { name_en: "Another shack" } })] })).toMatchObject({ code: "not_an_option" });
    expect(await refused({ looked, added: [{ kind: "restaurant", page: PAGE, data: { name_en: "No id", city: "lisbon", tier: "local" } }] })).toMatchObject({ code: "not_an_option" });
    expect(await refused({ looked, added: [found("twice", PAGE), found("twice", PAGE, { data: { name_en: "Twice again" } })] })).toMatchObject({ code: "not_an_option" });
    // What marks it as found is the Worker's to set: a report cannot say it is chosen, a person's, or from another page.
    expect(await refused({ looked, added: [found("corner-noodles", PAGE, { data: { status: "chosen" } })] })).toMatchObject({ code: "not_an_option" });
    expect(await refused({ looked, added: [found("corner-noodles", PAGE, { data: { suggested_by: h.id("Blair") } })] })).toMatchObject({ code: "not_an_option" });
    expect(await refused({ looked, added: [found("corner-noodles", PAGE, { data: { source_url: `${GUIDE}/another-page` } })] })).toMatchObject({ code: "not_an_option" });
    // The page is one that was read, on one of the trip's sites, under the section the owner listed.
    expect(await refused({ looked: [], added: [found("corner-noodles", PAGE)] })).toMatchObject({ code: "not_an_option" });
    expect(await refused({ looked: [{ url: "https://elsewhere.example.com/x", source: GUIDE }] })).toMatchObject({ code: "wrong_site" });
    expect(await refused({ looked: [{ url: "https://guide.example.org/drink/bars", source: GUIDE }] })).toMatchObject({ code: "wrong_site" });
    expect(await refused({ looked: [{ url: PAGE, source: "https://elsewhere.example.com" }] })).toMatchObject({ code: "unknown_source" });
    // A row the plan's schema refuses is refused here, with the field.
    expect(await refused({ looked, added: [found("corner-noodles", PAGE, { data: { tier: "not-a-tier" } })] })).toMatchObject({ code: "invalid_row", problems: [expect.stringMatching(/^corner-noodles: .*tier/)] });
    expect(await draftRow("corner-noodles")).toBeNull();
    expect(await count("discovery_items")).toBe(0);
    expect(await count("discovery_pages")).toBe(0);
    // Stated as the Worker would set them, they are accepted.
    expect((await report({ looked, added: [found("corner-noodles", PAGE, { data: { status: "suggested", suggested_by: "triage", source_url: PAGE } })] })).status).toBe(200);
  });

  it("is refused for a duplicate (a rejected one too, and two in one report), an event outside the trip, and too many from one site", async () => {
    const looked = [{ url: PAGE, source: GUIDE }];
    // Two new rows for one place: the later one is the duplicate.
    expect(await refused({ looked, added: [found("corner-noodles", PAGE), found("corner-noodles-2", PAGE, { data: { name_en: "Found corner-noodles" } })] })).toMatchObject({
      code: "duplicate",
      problems: [expect.stringMatching(/^corner-noodles-2: the plan already has it as corner-noodles$/)],
    });
    // A rejected option is still in the plan under that name: it is never added again.
    await h.tripDb.prepare("UPDATE plan_items SET status='rejected' WHERE id='lx-fish-grill'").run();
    expect(await refused({ looked, added: [found("fish-shack-again", PAGE, { data: { name_en: "Grelhados do Largo" } })] })).toMatchObject({ code: "duplicate" });

    const late = `${LISTINGS}/spring-fair`;
    expect(await refused({ looked: [{ url: late, source: LISTINGS }], added: [found("spring-fair", late, { kind: "experience", data: { date: "2027-04-02" } })] })).toMatchObject({ code: "outside_dates" });
    // The guide was given for food only.
    expect(await refused({ looked, added: [found("quay-walk", PAGE, { kind: "experience" })] })).toMatchObject({ code: "kind_not_wanted" });

    const ids = Array.from({ length: DISCOVER_SOURCE_CAP + 1 }, (_, i) => `guide-find-${i}`);
    expect(await refused({ looked, added: ids.map((id) => found(id, PAGE)) })).toMatchObject({ code: "source_cap" });
    expect(await count("discovery_items")).toBe(0);
    expect(await count("plan_items WHERE id LIKE 'guide-find-%'")).toBe(0);
    // Within the limit, they are recorded; a second report in the same day counts them.
    expect((await report({ looked, added: ids.slice(0, DISCOVER_SOURCE_CAP).map((id) => found(id, PAGE)) })).status).toBe(200);
    expect(await refused({ looked: [], added: [found(ids[DISCOVER_SOURCE_CAP], PAGE)] })).toMatchObject({ code: "source_cap" });
    expect(await count("plan_items WHERE id LIKE 'guide-find-%'")).toBe(DISCOVER_SOURCE_CAP);
  });

  it("is refused when it reads more pages on one site than a run may, over every report of the run", async () => {
    const pages = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ url: `${GUIDE}/article-${from + i}`, source: GUIDE }));
    expect(await refused({ looked: pages(DISCOVER_PAGES_PER_SOURCE + 1) })).toMatchObject({ code: "page_cap", problems: [expect.stringContaining(GUIDE)] });
    expect(await count("discovery_pages")).toBe(0);
    // Up to the limit on each site is a look.
    const other = Array.from({ length: DISCOVER_PAGES_PER_SOURCE }, (_, i) => ({ url: `${LISTINGS}/event-${i}`, source: LISTINGS }));
    expect((await report({ looked: [...pages(DISCOVER_PAGES_PER_SOURCE - 1), ...other] })).json).toMatchObject({ looked: 2 * DISCOVER_PAGES_PER_SOURCE - 1 });
    // A second report of the same look: a page already reported is not another page, the last one allowed is taken, and one more is refused.
    expect((await report({ looked: [...pages(1), ...pages(1, DISCOVER_PAGES_PER_SOURCE - 1)] })).status).toBe(200);
    expect(await refused({ looked: pages(1, DISCOVER_PAGES_PER_SOURCE) })).toMatchObject({ code: "page_cap" });
    expect(await count("discovery_pages")).toBe(2 * DISCOVER_PAGES_PER_SOURCE);
  });

  // The checks and the write are one decision: what changes between them (the report is stopped just before its batch) refuses the batch,
  // and the report is checked again against the tables as they are.
  const threeFromGuide = (name: string) => ({ looked: [{ url: PAGE, source: GUIDE }], added: Array.from({ length: DISCOVER_SOURCE_CAP }, (_, i) => found(`${name}-${i}`, PAGE)) });

  it("holds the limits for reports that arrive together: only as many options as a run may add are ever in the draft", async () => {
    const revision = (await brief()).revision as string;
    const stopped = h.hold(/INSERT INTO plan_fence/);
    const first = report({ revision, ...threeFromGuide("first") }); // passes its checks, then waits at its write
    await stopped.reached;
    const second = await report({ revision, ...threeFromGuide("second") });
    expect(second.status, second.text).toBe(200);
    stopped.release();
    const late = await first;
    expect(late.status, late.text).toBe(400);
    expect(late.json).toMatchObject({ code: "source_cap" });
    expect(await count("discovery_items")).toBe(DISCOVER_SOURCE_CAP);
    expect(await count("plan_items WHERE id LIKE 'first-%' OR id LIKE 'second-%'")).toBe(DISCOVER_SOURCE_CAP);
    // The run's count is of the rows it stored.
    expect(await h.tripDb.prepare("SELECT added FROM discovery_runs WHERE id=?").bind(second.json.run).first()).toEqual({ added: DISCOVER_SOURCE_CAP });
    expect(await count("discovery_runs")).toBe(1);
  });

  it("is judged against the sites as they are when it is written: a site an owner removes while it is being recorded takes its options with it", async () => {
    const revision = (await brief()).revision as string;
    const stopped = h.hold(/INSERT INTO plan_fence/);
    const sent = report({ revision, looked: [{ url: PAGE, source: GUIDE }], added: [found("corner-noodles", PAGE)] });
    await stopped.reached;
    expect((await sites([{ url: LISTINGS, kinds: ["food", "things", "shops"] }])).status).toBe(200);
    stopped.release();
    const r = await sent;
    expect(r.status, r.text).toBe(400);
    expect(r.json).toMatchObject({ code: "unknown_source" });
    expect(await draftRow("corner-noodles")).toBeNull();
    expect(await count("discovery_items")).toBe(0);
  });

  it("is judged against the plan as it is when it is written: the same place added by hand while it is being recorded makes it a duplicate", async () => {
    const stopped = h.hold(/INSERT INTO plan_fence/);
    const sent = report({ revision: (await brief()).revision, looked: [{ url: PAGE, source: GUIDE }], added: [found("corner-noodles", PAGE, { data: { name_en: "Corner Noodles" } })] });
    await stopped.reached;
    const byHand = await h.call("PUT", "/api/plan/items/blair-pick", { kind: "restaurant", data: { id: "blair-pick", status: "suggested", city: "lisbon", name_en: "Corner noodles", tier: "local", suggested_by: h.id("Blair") } }, BLAIR);
    expect(byHand.status, byHand.text).toBe(201);
    stopped.release();
    const r = await sent;
    expect(r.status, r.text).toBe(400);
    expect(r.json).toMatchObject({ code: "duplicate", problems: [expect.stringContaining("blair-pick")] });
    expect(await draftRow("corner-noodles")).toBeNull();
  });

  it("does not mark a list an owner changed during the run as looked through", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    // The list is saved at this test's own time.
    await sites([]);
    await twoSites();
    expect((await h.call("POST", "/api/triage/lock", { run: "run-1" }, TRIAGE)).status).toBe(200);
    const given = await brief();
    // While the run reads, an owner adds a site. The run reports the list it was given.
    vi.setSystemTime(new Date("2026-12-03T12:05:00Z"));
    await sites([{ url: GUIDE, label: "The city guide", kinds: ["food"] }, { url: LISTINGS, kinds: ["food", "things", "shops"] }, { url: "https://whats-on.example.org" }]);
    expect((await brief()).revision).not.toBe(given.revision);
    vi.setSystemTime(new Date("2026-12-03T12:06:00Z"));
    expect((await report({ revision: given.revision, looked: [{ url: PAGE, source: GUIDE }], added: [found("corner-noodles", PAGE)] })).status).toBe(200);
    // The new list is still due once it has been left alone, though a report came after the change; and the run letting go does not settle it.
    vi.setSystemTime(new Date("2026-12-03T12:08:00Z"));
    expect(await brief()).toMatchObject({ due: true, reason: "sources_changed" });
    expect((await h.call("POST", "/api/triage/unlock", { run: "run-1" }, TRIAGE)).status).toBe(200);
    expect(await brief()).toMatchObject({ due: true, reason: "sources_changed" });
    expect((await h.inTrip(() => waitingWork())).counts.discover).toBe(1);
    // The next run is given the new list, and its report settles it.
    const next = await brief();
    expect((await report({ revision: next.revision, looked: [] })).status).toBe(200);
    expect(await brief()).toMatchObject({ due: false, reason: "not_due" });
  });
});

