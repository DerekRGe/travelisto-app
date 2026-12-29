/** Live weather: Open-Meteo fetched by the cron every 6 hours, stored in D1, served to everyone signed in. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { addDays } from "../src/shared/deadline";
import { tripSettings } from "../src/shared/trip-settings";
import { FIXTURE_ROOT, readTripSettings } from "../scripts/content-root";
import { readPlanFolder } from "../scripts/plan-folder";
import { parseForecast, refreshWeather, townsOfPlan, weatherDue } from "./weather";

// The day before the trip, its first day and its second.
const [BEFORE, D1, D2] = [addDays(tripSettings().dates.start, -1), tripSettings().dates.start, addDays(tripSettings().dates.start, 1)];
const FIRST = tripSettings().weatherCities[0].city;
const LAST = tripSettings().weatherCities[tripSettings().weatherCities.length - 1].city;
/** Midnight UTC, `n` days before the trip starts. */
const before = (n: number, time = "00:00:00") => `${addDays(tripSettings().dates.start, -n)}T${time}Z`;

let h: Harness;
let fetchMock: ReturnType<typeof vi.fn>;
let weather: () => Response | Promise<Response>;
/** Calls to Open-Meteo (the cron also asks the ECB for exchange rates). */
const weatherCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("https://api.open-meteo.com/"));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Open-Meteo's multi-location answer: one object per city, three days around the trip's start. */
const openMeteo = (tMax = 8, towns = tripSettings().weatherCities.length) =>
  Array.from({ length: towns }, (_, i) => ({
    daily: {
      time: [BEFORE, D1, D2],
      weather_code: [0, 3, 61],
      temperature_2m_max: [tMax, tMax + 1, tMax + 2],
      temperature_2m_min: [-1, i, 2],
      apparent_temperature_max: [6, 7, 8],
      apparent_temperature_min: [-4, -3, -2],
      precipitation_probability_max: [0, 10, 80.4],
      precipitation_sum: [0, 0, 4.2],
      wind_speed_10m_max: [12, 15, 20],
    },
  }));

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM meta WHERE key LIKE 'weather_%'").run();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(before(6)));
  weather = () => Response.json(openMeteo());
  fetchMock = vi.fn(async (u: unknown) => (String(u).startsWith("https://api.open-meteo.com/") ? weather() : new Response("offline", { status: 503 })));
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as typeof fetch);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("parseForecast", () => {
  it("keeps only the trip's days, per city, with rounded codes and chances", () => {
    const rows = parseForecast(openMeteo());
    expect(rows).toHaveLength(tripSettings().weatherCities.length * 2);
    expect(rows[0]).toEqual({ city: FIRST, date: D1, code: 3, t_max: 9, t_min: 0, feels_max: 7, feels_min: -3, rain_chance: 10, rain_mm: 0, wind_max: 15 });
    expect(rows.find((r) => r.city === LAST && r.date === D2)?.rain_chance).toBe(80);
  });
  it("tolerates missing fields and a single-object answer, and skips empty days", () => {
    expect(parseForecast({ daily: { time: [D1, D2], temperature_2m_max: [9, null] } })).toEqual([
      { city: FIRST, date: D1, code: null, t_max: 9, t_min: null, feels_max: null, feels_min: null, rain_chance: null, rain_mm: null, wind_max: null },
    ]);
    expect(parseForecast(null)).toEqual([]);
  });
});

describe("GET /api/weather", () => {
  it("fetches on first read, then serves the stored copy, family included", async () => {
    const first = await h.call("GET", "/api/weather", undefined, { as: "mum@example.com" });
    expect(first.status).toBe(200);
    expect(first.json.fetched_at).toBe(new Date(before(6)).toISOString());
    expect(first.json.days).toHaveLength(tripSettings().weatherCities.length * 2);
    const url = new URL(String(weatherCalls()[0][0]));
    expect(url.origin + url.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    expect(url.searchParams.get("timezone")).toBe(tripSettings().timeZone);
    expect(url.searchParams.get("latitude")?.split(",")).toHaveLength(tripSettings().weatherCities.length);

    const again = await h.call("GET", "/api/weather");
    expect(again.json.days).toHaveLength(tripSettings().weatherCities.length * 2);
    expect(weatherCalls()).toHaveLength(1);
  });

  it("answers an empty forecast when Open-Meteo is down, and waits 30 min before asking again", async () => {
    weather = () => new Response("busy", { status: 503 });
    const res = await h.call("GET", "/api/weather");
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ fetched_at: null, days: [] });
    await h.call("GET", "/api/weather");
    await h.scheduled();
    expect(weatherCalls()).toHaveLength(1);
    vi.setSystemTime(new Date(before(6, "00:31:00")));
    expect(await h.inTrip(() => weatherDue())).toBe(true);
  });

  it("serves the old forecast while refreshing on the same plan", async () => {
    await h.call("GET", "/api/weather");
    vi.setSystemTime(new Date(before(6, "06:00:00")));
    weather = () => Response.json(openMeteo(12));
    const stale = await h.call("GET", "/api/weather");
    expect(stale.json.fetched_at).toBe(new Date(before(6)).toISOString());
    expect(stale.json.days[0].t_max).toBe(9);
    expect((await h.call("GET", "/api/weather")).json.days[0].t_max).toBe(13);
  });
});

describe("the cron", () => {
  it("refreshes every 6 hours, replacing the stored days", async () => {
    await h.scheduled();
    expect(weatherCalls()).toHaveLength(1);
    vi.setSystemTime(new Date(before(6, "05:59:00")));
    await h.scheduled();
    expect(weatherCalls()).toHaveLength(1);

    weather = () => Response.json(openMeteo(12));
    vi.setSystemTime(new Date(before(6, "06:00:00")));
    await h.scheduled();
    expect(weatherCalls()).toHaveLength(2);
    const res = await h.call("GET", "/api/weather");
    expect(res.json.fetched_at).toBe(new Date(before(6, "06:00:00")).toISOString());
    expect(res.json.days.find((d: { city: string; date: string }) => d.city === FIRST && d.date === D1).t_max).toBe(13);
  });

  it("stops after the trip", async () => {
    vi.setSystemTime(new Date(`${addDays(tripSettings().dates.end, 2)}T00:00:00Z`));
    await h.scheduled();
    expect(weatherCalls()).toHaveLength(0);
  });
});

describe("a trip whose settings name no weather towns (issue 66)", () => {
  const W = "weatherless.test";
  const ALEX = { host: W, as: "alex@example.com" };
  const forecast = () => h.call("GET", "/api/weather", undefined, ALEX);
  const due = () => h.inTrip(() => weatherDue(), W);

  async function addWeatherlessTrip() {
    const { climate: _climate, ...settings } = readTripSettings();
    await h.addTrip("trip-w", W, { ...settings, name: "No Towns Trip", weatherCities: [] });
  }

  async function publishFixture(removePortoCoordinates = false) {
    const source = readPlanFolder(FIXTURE_ROOT);
    if (removePortoCoordinates) {
      const porto = source.items.destinations.rows.find((row) => row.id === "dest-porto")!;
      porto.lat = porto.lng = "";
    }
    expect((await h.call("PUT", "/api/plan/source", source, ALEX)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
  }

  it("townsOfPlan: the plan's places that are not rejected and have coordinates, the ones a day is in first, by the slug days use", () => {
    const content = {
      days: [{ city: "porto" }, { city: "transit" }],
      destinations: [
        { id: "dest-lisbon", status: "candidate", lat: 38.6, lng: -8.3 },
        { id: "dest-porto", status: "chosen", lat: 39, lng: -8.1 },
        { id: "dest-lagos", status: "rejected", lat: 39.7, lng: -8.9 },
        { id: "dest-nowhere", status: "chosen" },
        { id: "dest-offmap", status: "chosen", lat: 123, lng: 0 },
        { id: "dest-porto", status: "chosen", lat: 1, lng: 1 },
      ],
    };
    expect(townsOfPlan(content)).toEqual([
      { city: "porto", lat: 39, lng: -8.1 },
      { city: "lisbon", lat: 38.6, lng: -8.3 },
    ]);
    for (const empty of [null, {}, { destinations: "x", days: 3 }, { destinations: [null, 4, {}] }]) expect(townsOfPlan(empty)).toEqual([]);
  });

  it("asks for the towns of its published plan, from the first read after the publish", async () => {
    await addWeatherlessTrip();
    // Open-Meteo answers one object per town asked for (the mock is called inside the trip's request, whose settings name none).
    weather = () => Response.json(openMeteo(8, 3));
    // Before its plan is published the read is answered and marked as done for now, whatever it found.
    expect((await forecast()).status).toBe(200);
    const before = weatherCalls().length;
    await forecast();
    expect(weatherCalls()).toHaveLength(before);

    // A publish (the places may have changed) makes the next read ask again, without waiting out the 6 hours.
    await publishFixture();
    const first = await forecast();
    expect(weatherCalls()).toHaveLength(before + 1);
    const asked = new URL(String(weatherCalls().at(-1)?.[0])).searchParams;
    // The fixture plan: three places the days are in, and one rejected place that is not asked for.
    expect(asked.get("latitude")?.split(",")).toHaveLength(3);
    const days = first.json.days as { city: string }[];
    expect([...new Set(days.map((d) => d.city))].sort()).toEqual(["lisbon", "porto", "sintra"]);
    expect(days).toHaveLength(3 * 2);
  });

  it("serves new forecasts on the first read after republishing and keeps past days", async () => {
    await addWeatherlessTrip();
    await publishFixture();
    weather = () => Response.json(openMeteo(8, 3));
    const first = await forecast();
    const pastDays = first.json.days.filter((day: { date: string }) => day.date === D1);
    expect(pastDays).toHaveLength(3);

    const now = new Date(`${D2}T12:00:00Z`);
    vi.setSystemTime(now);
    await publishFixture(true);
    weather = () => Response.json([{ daily: { time: [D2], temperature_2m_max: [20] } }, { daily: { time: [D2], temperature_2m_max: [21] } }]);
    const republished = await forecast();
    expect(republished.json.fetched_at).toBe(now.toISOString());
    expect(republished.json.days.filter((day: { date: string }) => day.date === D1)).toEqual(pastDays);
    expect(republished.json.days.filter((day: { date: string }) => day.date === D2)).toMatchObject([
      { city: "lisbon", t_max: 20 },
      { city: "sintra", t_max: 21 },
    ]);
  });

  it("discards forecasts that finish fetching for a superseded plan", async () => {
    await addWeatherlessTrip();
    await publishFixture();
    const response = deferred<Response>();
    const reached = deferred<void>();
    weather = () => {
      reached.resolve();
      return response.promise;
    };

    const refreshing = h.inTrip(() => refreshWeather(h.env), W);
    await reached.promise;
    try {
      await publishFixture(true);
    } finally {
      response.resolve(Response.json(openMeteo(8, 3)));
    }
    expect(await refreshing).toBe(0);
    expect(await due()).toBe(true);
    expect((await h.tripDbFor("trip-w").prepare("SELECT * FROM weather_forecasts").all()).results).toEqual([]);
  });

  it("ignores an empty forecast attempt that finishes after the first publish", async () => {
    await addWeatherlessTrip();
    const content = deferred<Response>();
    const reached = deferred<void>();
    vi.spyOn(h.env.ASSETS, "fetch").mockImplementationOnce(() => {
      reached.resolve();
      return content.promise;
    });

    const refreshing = h.inTrip(() => refreshWeather(h.env), W);
    await reached.promise;
    try {
      await publishFixture();
    } finally {
      content.resolve(Response.json({ destinations: [] }));
    }
    expect(await refreshing).toBe(0);
    expect(await due()).toBe(true);
  });

  it("backs off for 30 minutes after a failed published-plan read", async () => {
    await addWeatherlessTrip();
    await publishFixture();
    const files = h.env.FILES;
    try {
      h.env.FILES = undefined;
      expect((await forecast()).json).toEqual({ fetched_at: null, days: [] });
    } finally {
      h.env.FILES = files;
    }
    vi.setSystemTime(new Date(before(6, "00:29:00")));
    expect(await due()).toBe(false);
    expect(weatherCalls()).toHaveLength(0);

    vi.setSystemTime(new Date(before(6, "00:30:00")));
    expect(await due()).toBe(true);
    weather = () => Response.json(openMeteo(8, 3));
    expect((await forecast()).json.days).toHaveLength(6);
  });

  it("works out typical days for its plan's towns from ten years of history, once, and sends them with the forecast", async () => {
    const { climate: _climate, ...settings } = readTripSettings();
    await h.addTrip("trip-w", W, { ...settings, name: "No Towns Trip", weatherCities: [] });
    expect((await h.call("PUT", "/api/plan/source", readPlanFolder(FIXTURE_ROOT), ALEX)).status).toBe(200);
    expect((await h.call("POST", "/api/plan/publish", {}, ALEX)).status).toBe(200);
    weather = () => Response.json(openMeteo(8, 3));
    // The archive: one object per town asked for; every day of ten years 20 by day, and a degree warmer at night for each later town.
    const archive = vi.fn((u: URL) => {
      const [from, to] = [u.searchParams.get("start_date")!, u.searchParams.get("end_date")!];
      const time: string[] = [];
      for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) time.push(new Date(t).toISOString().slice(0, 10));
      const towns = u.searchParams.get("latitude")!.split(",").length;
      return Response.json(Array.from({ length: towns }, (_, i) => ({ daily: { time, temperature_2m_max: time.map(() => 20), temperature_2m_min: time.map(() => 10 + i), precipitation_sum: time.map(() => 0) } })));
    });
    let archiveDown = true;
    fetchMock.mockImplementation(async (u: unknown) => {
      const url = new URL(String(u));
      if (url.origin === "https://archive-api.open-meteo.com") return archiveDown ? new Response("busy", { status: 503 }) : archive(url);
      return url.origin === "https://api.open-meteo.com" ? weather() : new Response("offline", { status: 503 });
    });
    const read = async () => (await h.call("GET", "/api/weather", undefined, ALEX)).json as { days: unknown[]; climate?: Record<string, Record<string, number[]>> };

    // The archive is down: the forecast is answered all the same, with no typical days, and it is not asked again for 30 minutes.
    expect((await read()).days).toHaveLength(3 * 2);
    await h.scheduled();
    expect((await read()).climate).toBeUndefined();
    expect(archive).not.toHaveBeenCalled();

    archiveDown = false;
    vi.setSystemTime(new Date(before(6, "00:31:00")));
    await h.scheduled();
    expect(archive).toHaveBeenCalledTimes(1);
    const asked = archive.mock.calls[0][0].searchParams;
    // Ten whole years before the trip's "today" (it is six days before a trip in 2027), three towns in one request.
    expect([asked.get("start_date"), asked.get("end_date")]).toEqual([`${Number(before(6).slice(0, 4)) - 10}-01-01`, `${Number(before(6).slice(0, 4)) - 1}-12-31`]);
    expect(asked.get("latitude")?.split(",")).toHaveLength(3);
    expect(asked.get("timezone")).toBe(settings.timeZone);

    const { climate } = await read();
    expect(Object.keys(climate ?? {}).sort()).toEqual(["lisbon", "porto", "sintra"]);
    // Every date of the trip's window, for each town, in the settings' own shape.
    const window = tripSettings().dates;
    const first = Object.values(climate!)[0];
    expect(first[window.windowStart.slice(5)]).toEqual([20, 10, 10, 20, 0]);
    expect(first[window.windowEnd.slice(5)]).toEqual([20, 10, 10, 20, 0]);
    expect(first[D1.slice(5)]).toBeDefined();
    expect(new Set(Object.values(climate!).map((days) => days[D1.slice(5)][1]))).toEqual(new Set([10, 11, 12]));

    // Settled: later ticks and reads ask the archive for nothing more.
    vi.setSystemTime(new Date(before(5)));
    await h.scheduled();
    await read();
    await h.scheduled();
    expect(archive).toHaveBeenCalledTimes(1);
  });

  it("a trip whose settings carry its typical days is sent none and the archive is never asked", async () => {
    await h.call("GET", "/api/weather");
    await h.scheduled();
    expect((await h.call("GET", "/api/weather")).json.climate).toBeUndefined();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("archive-api"))).toHaveLength(0);
  });
});
