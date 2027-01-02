/**
 * The timer puts what it can on the map without the routine (roadmap O.10e, O.10f; docs/development/architecture.md section 9, rows 22 and 15):
 * a hand-added option's coordinates from its map link or one clear map-search match, and an event's typed address as a private place.
 * Every request is a mock: nothing here reaches the internet.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import type { PlanSource } from "../src/shared/plan/source";
import { geocoderEndpoint, readAnswer, timing, USER_AGENT } from "./geocoder";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const TRIAGE = { triage: true };

/** What the mock map search answers, by a word of the question; every request it gets is kept. */
let answers: Record<string, { lat: string; lon: string }[]>;
let requests: { url: URL; agent: string | null }[];
let status: number;
let whileAsking: (() => Promise<unknown>) | null;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());

const city = fixture.items.destinations.rows[0].id.replace(/^dest-/, "");
const cityName = fixture.items.destinations.rows[0].name_en;
const day = fixture.days[0];
const dayDate = String((day.data as { date?: unknown }).date ?? "");
const dayCityOf = String((day.data as { city?: unknown }).city ?? "");

beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
  expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
  await h.db.prepare("DELETE FROM platform_meta WHERE key LIKE 'geocode%'").run();
  answers = {};
  requests = [];
  status = 200;
  whileAsking = null;
  timing.sleep = async () => {};
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (!/nominatim|geo\.example/.test(url.hostname)) return new Response("{}", { status: 503 }); // the timer's other jobs (rates, weather) are not under test
    requests.push({ url, agent: new Headers(init?.headers).get("user-agent") });
    await whileAsking?.();
    if (status !== 200) return new Response("no", { status });
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const hit = Object.entries(answers).find(([word]) => q.includes(word));
    return Response.json(hit?.[1] ?? []);
  });
});

const quickAdd = (id: string, over: Record<string, string> = {}) =>
  h.call("PUT", `/api/plan/items/${id}`, { kind: "restaurant", quick_add: true, data: { id, status: "suggested", city, name_en: "Corner Noodles", tier: "local", source_type: "idea", suggested_by: h.id("Blair"), ...over } }, { ...BLAIR, headers: { "x-idempotency-key": `key-${id}` } });
const row = async (id: string) => JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind(id).first<{ data: string }>())!.data) as Record<string, string>;
const tick = () => h.scheduled();
const GOOGLE = "https://www.google.com/maps/place/Corner+Noodles/@41.4,2.17,17z/data=!3d41.4037!4d2.1745";

describe("coordinates for a hand-added option (O.10e)", () => {
  it("come from its map link when the link holds them, with no request to the map search", async () => {
    expect((await quickAdd("corner-noodles", { source_url: GOOGLE })).status).toBe(201);
    await tick();
    expect(await row("corner-noodles")).toMatchObject({ lat: "41.4037", lng: "2.1745" });
    expect(requests).toHaveLength(0);
    // Written as the app, through the plan's own write path: its change log names the writer, and the option stays a hand-added one.
    const log = await h.tripDb.prepare("SELECT by_id, action FROM plan_changes WHERE row_id='corner-noodles' ORDER BY id DESC LIMIT 1").first<{ by_id: string; action: string }>();
    expect(log).toEqual({ by_id: "triage", action: "change" });
    expect(((await h.call("GET", "/api/state", undefined, ALEX)).json.explore_added as { id: string; item?: { lat?: number } }[]).find((e) => e.id === "corner-noodles")?.item?.lat).toBe(41.4037);
  });

  it("come from one clear map-search match for the name and the city, asked politely", async () => {
    answers = { "corner noodles": [{ lat: "41.40371", lon: "2.17452" }, { lat: "41.40372", lon: "2.17451" }] }; // a building and its point: one place
    await quickAdd("corner-noodles");
    await tick();
    expect(await row("corner-noodles")).toMatchObject({ lat: "41.40371", lng: "2.17452" });
    expect(requests).toHaveLength(1);
    expect(requests[0].agent).toBe(USER_AGENT);
    expect(requests[0].url.hostname).toBe("nominatim.openstreetmap.org");
    expect(requests[0].url.searchParams.get("q")).toBe(`Corner Noodles, ${cityName}`);
    expect(USER_AGENT).not.toMatch(/@|\d/);
  });

  it("stay unset when the match is ambiguous or absent, and the same question is never asked twice", async () => {
    answers = { "corner noodles": [{ lat: "41.40", lon: "2.17" }, { lat: "41.50", lon: "2.20" }] };
    await quickAdd("corner-noodles");
    await quickAdd("far-away", { name_en: "Nowhere Cafe" });
    await tick();
    expect(await row("corner-noodles")).not.toHaveProperty("lat");
    expect(await row("far-away")).not.toHaveProperty("lat");
    expect(requests).toHaveLength(2);
    // The next tick leaves both alone (the rows are remembered), and a second row with the same name and city is answered from the stored answer.
    await tick();
    await quickAdd("corner-noodles-two");
    await tick();
    expect(requests).toHaveLength(2);
    expect(await row("corner-noodles-two")).not.toHaveProperty("lat");
  });

  it("never overwrite a value a person typed, and an edit that lands while it works wins", async () => {
    answers = { noodles: [{ lat: "10.0", lon: "20.0" }] };
    await quickAdd("typed", { lat: "41.5", lng: "2.2" });
    await tick();
    expect(await row("typed")).toMatchObject({ lat: "41.5", lng: "2.2" });
    expect(requests).toHaveLength(0);
    // A person edits the row (a new revision) between the timer's read and its write: the write is refused.
    await quickAdd("raced");
    answers = { noodles: [{ lat: "10.0", lon: "20.0" }] };
    whileAsking = () => h.tripDb.prepare("UPDATE plan_items SET revision = revision + 1000 WHERE id='raced'").run();
    await tick();
    expect(await row("raced")).not.toHaveProperty("lat");
  });

  it("skip a trip whose agent lock is held, a rejected option, and a trip with the map search off", async () => {
    answers = { noodles: [{ lat: "10.0", lon: "20.0" }] };
    await quickAdd("held");
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)").bind(JSON.stringify({ run: "run-1", at: new Date().toISOString() }), new Date().toISOString()).run();
    await tick();
    expect(await row("held")).not.toHaveProperty("lat");
    expect(requests).toHaveLength(0);
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
    expect(geocoderEndpoint({ GEOCODER: "off" })).toBeNull();
    expect(geocoderEndpoint({ DEV_NO_OUTBOUND: "1" })).toBeNull();
    expect(geocoderEndpoint({ GEOCODER_URL: "http://plain.example" })).toBeNull();
    expect(geocoderEndpoint({ GEOCODER_URL: "https://geo.example/nominatim" })?.hostname).toBe("geo.example");
  });

  it("limit how many rows a tick looks at, and space the requests a second apart", async () => {
    const gaps: number[] = [];
    timing.sleep = async (ms) => void gaps.push(ms);
    for (const n of [1, 2, 3, 4, 5]) await quickAdd(`opt-${n}`, { name_en: `Place ${n}` });
    answers = { place: [{ lat: "10.0", lon: "20.0" }] };
    await tick();
    const done = (await Promise.all([1, 2, 3, 4, 5].map((n) => row(`opt-${n}`)))).filter((r) => r.lat).length;
    expect(done).toBe(3);
    expect(requests).toHaveLength(3);
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(timing.gapMs);
    await tick();
    expect((await Promise.all([1, 2, 3, 4, 5].map((n) => row(`opt-${n}`)))).filter((r) => r.lat)).toHaveLength(5);
  });

  it("leave work for a later tick when the service refuses, and pause its lookups for an hour", async () => {
    status = 429;
    await quickAdd("corner-noodles");
    await tick();
    expect(requests).toHaveLength(1);
    expect(await row("corner-noodles")).not.toHaveProperty("lat");
    status = 200;
    answers = { noodles: [{ lat: "10.0", lon: "20.0" }] };
    await tick();
    expect(requests).toHaveLength(1); // paused: no second request
    await h.db.prepare("DELETE FROM platform_meta WHERE key='geocode_pause_until'").run();
    await tick();
    expect(await row("corner-noodles")).toMatchObject({ lat: "10", lng: "20" });
  });
});

describe("the routine's guarded publish and the timer's map writes", () => {
  const status = async () => (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, TRIAGE)).json;

  it("carries a hand-added option's coordinates, but still refuses an ordinary draft edit", async () => {
    expect((await quickAdd("corner-noodles", { source_url: GOOGLE })).status).toBe(201);
    await tick();
    expect(await row("corner-noodles")).toMatchObject({ lat: "41.4037" });
    expect((await status()).otherUnpublished).toBe(0);
    // A person's edit of another row is other work: the guard holds.
    const first = fixture.items.restaurants.rows[0];
    expect((await h.call("PUT", `/api/plan/items/${first.id}`, { kind: "restaurant", data: { ...first, name_en: "Renamed" } }, BLAIR)).status).toBe(200);
    const held = await status();
    expect(held.otherUnpublished).toBe(1);
    expect((await h.call("POST", "/api/triage/plan/publish", { triage_since: held.generation }, TRIAGE)).status).toBe(409);
  });

  it("is not starved by many earlier options the map search could not place", async () => {
    for (let i = 0; i < 50; i++) expect((await quickAdd(`miss-${i}`, { name_en: `Miss ${i}` })).status).toBe(201);
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) SELECT 'geo_tried:' || id, CAST(revision AS TEXT), ? FROM plan_items WHERE id LIKE 'miss-%'").bind(new Date().toISOString()).run();
    answers = { "late bloomer": [{ lat: "10.0", lon: "20.0" }] };
    expect((await quickAdd("late", { name_en: "Late Bloomer" })).status).toBe(201);
    await tick();
    expect(await row("late")).toMatchObject({ lat: "10", lng: "20" });
    expect(requests).toHaveLength(1);
  });
});

describe("an event's typed address becomes a private place (O.10f)", () => {
  const edit = (id: string, address: string | null) =>
    h.tripDb
      .prepare("INSERT INTO stop_edits (id,date,action,title,kind,time,address,set_by_id,set_at) VALUES (?,?,'add','Potluck','activity','18:00',?,?,?)")
      .bind(id, dayDate, address, h.id("Blair"), new Date().toISOString())
      .run();
  const edits = async () => (await h.tripDb.prepare("SELECT id, item_id FROM stop_edits ORDER BY id").all<{ id: string; item_id: string | null }>()).results;
  const pending = async () => ((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places as { id: string }[]).map((e) => e.id);
  beforeEach(() => {
    h.env.GEOCODE_EVENT_ADDRESSES = "on";
  });
  afterAll(() => {
    h.env.GEOCODE_EVENT_ADDRESSES = undefined;
  });

  it("an address is not sent to the map search unless the deployment opts in", async () => {
    h.env.GEOCODE_EVENT_ADDRESSES = undefined;
    answers = { "12 rose": [{ lat: "41.5", lon: "2.2" }] };
    await edit("se-onematch1", "12 Rose St");
    await tick();
    await tick();
    expect(requests).toHaveLength(0);
    expect((await edits())[0].item_id).toBeNull();
    expect(await pending()).toEqual(["se-onematch1"]); // left for the agent, who sees the address as text
    h.env.GEOCODE_EVENT_ADDRESSES = "on";
    await tick();
    expect(requests).toHaveLength(1);
  });

  it("one match makes a private place in the draft; once a publish holds it the event refers to it and has its pin", async () => {
    expect(dayCityOf).toBeTruthy();
    answers = { "12 rose": [{ lat: "41.5", lon: "2.2" }] };
    await edit("se-onematch1", "12 Rose St");
    expect(await pending()).toEqual(["se-onematch1"]);
    await tick();
    const place = await row(`pl-event-${dayDate}-1`);
    expect(place).toMatchObject({ kind: "other", city: dayCityOf, name_en: "Potluck", address_local: "12 Rose St", lat: "41.5", lng: "2.2", private: "yes" });
    // Not linked yet: no publish holds the place. The agent is not asked to make a second one.
    expect((await edits())[0].item_id).toBeNull();
    expect(await pending()).toEqual([]);
    await tick();
    expect((await edits())[0].item_id).toBeNull();
    // The routine's guarded publish carries the timer's own place: it is not "other unpublished work".
    const status = (await h.call("GET", "/api/triage/plan/draft/triage-status", undefined, TRIAGE)).json;
    expect(status.otherUnpublished).toBe(0);
    expect((await h.call("POST", "/api/triage/plan/publish", { triage_since: status.generation }, TRIAGE)).status).toBe(200);
    await tick();
    expect((await edits())[0].item_id).toBe(`pl-event-${dayDate}-1`);
    // The place is private: travelers see it, family do not.
    expect((await h.call("GET", "/content/content.json", undefined, { as: "mum@example.com" })).text).not.toContain(`pl-event-${dayDate}-1`);
    expect(requests).toHaveLength(1);
  });

  it("a place made after the event got a new name takes that name, and a change of kind since does not bring the old one back", async () => {
    answers = { "12 rose": [{ lat: "41.5", lon: "2.2" }] };
    await edit("se-onematch1", "12 Rose St");
    const rename = (id: string, title: string, same: number) => h.tripDb.prepare("INSERT INTO stop_edits (id,date,action,stop_key,title,same_name,set_by_id,set_at) VALUES (?,?,'rename',?,?,?,'x',?)").bind(id, dayDate, `${dayDate}~se-onematch1`, title, same, `2099-01-01T00:00:0${same}Z`).run();
    await rename("se-newname001", "Fundraiser", 0);
    await rename("se-newkind001", "Potluck", 1);
    await tick();
    expect(await row(`pl-event-${dayDate}-1`)).toMatchObject({ name_en: "Fundraiser", address_local: "12 Rose St" });
  });

  it("each waiting address is listed under its own stop's name; one never renamed keeps what it was added as", async () => {
    await edit("se-plain00001", "1 First Rd");
    await edit("se-moved00001", "2 Second Rd");
    const put = h.tripDb.prepare("INSERT INTO stop_edits (id,date,action,stop_key,title,same_name,address,set_by_id,set_at) VALUES (?,?,'rename',?,?,?,?,'x',?)");
    await put.bind("se-where00001", dayDate, `${dayDate}~se-moved00001`, "A stale name", 1, "3 Third Rd", "2099-01-01T00:00:01Z").run();
    const listed = async () => ((await h.call("GET", "/api/triage/pending", undefined, TRIAGE)).json.stop_places as { id: string; title: string }[]).map((e) => [e.id, e.title]).sort();
    expect(await listed()).toEqual([["se-plain00001", "Potluck"], ["se-where00001", "Potluck"]]);
    await put.bind("se-named00001", dayDate, `${dayDate}~se-moved00001`, "Fundraiser", 0, null, "2099-01-01T00:00:02Z").run();
    expect(await listed()).toEqual([["se-plain00001", "Potluck"], ["se-where00001", "Fundraiser"]]);
  });

  it("several matches, or none, leave the address as text and the work waiting for the agent", async () => {
    answers = { "9 elm": [{ lat: "41.5", lon: "2.2" }, { lat: "40.0", lon: "3.0" }] };
    await edit("se-severalmat", "9 Elm Rd");
    await edit("se-nomatch001", "Unknown Lane");
    await edit("se-noaddress1", null);
    await tick();
    expect((await edits()).every((e) => e.item_id === null)).toBe(true);
    expect((await pending()).sort()).toEqual(["se-nomatch001", "se-severalmat"]);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM plan_items WHERE id LIKE 'pl-event-%'").first<{ n: number }>())!.n).toBe(0);
    await tick();
    expect(requests).toHaveLength(2); // each address asked once
  });

  it("is skipped while an agent run holds the trip, and a place a reset discarded is made again from the stored answer", async () => {
    answers = { "12 rose": [{ lat: "41.5", lon: "2.2" }] };
    await edit("se-onematch1", "12 Rose St");
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('triage_lock',?,?)").bind(JSON.stringify({ run: "run-1", at: new Date().toISOString() }), new Date().toISOString()).run();
    await tick();
    expect(requests).toHaveLength(0);
    await h.tripDb.prepare("DELETE FROM meta WHERE key='triage_lock'").run();
    await tick();
    expect(requests).toHaveLength(1);
    await h.tripDb.prepare("DELETE FROM plan_items WHERE id LIKE 'pl-event-%'").run();
    await tick();
    expect(await row(`pl-event-${dayDate}-1`)).toMatchObject({ private: "yes" });
    expect(requests).toHaveLength(1); // the same question is not asked again
  });
});

describe("the map search's answer", () => {
  it("reads nothing, one place or several, and rejects what is not a list", () => {
    expect(readAnswer([])).toEqual({ kind: "none" });
    expect(readAnswer([{ lat: "1.5", lon: "2.5" }])).toEqual({ kind: "one", lat: 1.5, lng: 2.5 });
    expect(readAnswer([{ lat: "1.5", lon: "2.5" }, { lat: "1.5003", lon: "2.5003" }])).toEqual({ kind: "one", lat: 1.5, lng: 2.5 });
    expect(readAnswer([{ lat: "1.5", lon: "2.5" }, { lat: "1.6", lon: "2.5" }])).toEqual({ kind: "many" });
    expect(readAnswer({ error: "x" })).toBeNull();
    expect(readAnswer([{ lat: "x", lon: "y" }])).toEqual({ kind: "none" });
  });
});
