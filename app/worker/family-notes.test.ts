/**
 * The travelers' notes on a stop ("Dinner at Cozinha da Serra (to book)") never reach a follower (roadmap D.6, O-F34):
 * not in the family file however it was published, not in a stop a traveler added in the app, and not through the
 * content.json a follower is served in its place. Travelers keep their notes.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const TODAY = "2027-02-11";

/** A family file published before notes were taken out at build time: the notes are still in it. */
const OLD_FAMILY_FILE = {
  family: true,
  generatedAt: "2026-11-01T00:00:00.000Z",
  days: [
    {
      date: TODAY,
      stops: [
        { time: "10:00", title: "Coast tour (to book)", key: `${TODAY}~n0` },
        { time: "13:00", title: "Lunch at the hall (ask for the terrace)", key: `${TODAY}~n1` },
        { time: "18:30", title: "Dinner at Cozinha da Serra （要预订）", key: `${TODAY}~n2` },
        { time: "evening", title: "Stars", key: `${TODAY}~n3` },
      ],
    },
  ],
};

beforeAll(async () => {
  h = await createHarness();
  const orig = h.env.ASSETS;
  h.env.ASSETS = {
    fetch: async (req: Request) => (/\/content\/(es-MX\/)?family\.json$/.test(new URL(req.url).pathname) ? Response.json(OLD_FAMILY_FILE) : orig.fetch(req)),
  } as unknown as Fetcher;
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-02-10T21:00:00Z")); // the morning of the 18th in the trip's time zone
});
afterEach(() => {
  vi.useRealTimers();
});

const titlesFor = async (path: string, who = MUM) => {
  const res = await h.call("GET", path, undefined, who);
  expect(res.status, path).toBe(200);
  return { titles: (res.json.days[0].stops as { title: string }[]).map((s) => s.title), text: JSON.stringify(res.json) };
};

describe("what a follower is sent of the travelers' notes", () => {
  it("serves every stop without its bracketed note, under every name for the plan file", async () => {
    for (const path of ["/content/content.json", "/content/family.json", "/content/es-MX/content.json", "/content/es-MX/family.json"]) {
      const { titles, text } = await titlesFor(path);
      expect(titles, path).toEqual(["Coast tour", "Lunch at the hall", "Dinner at Cozinha da Serra", "Stars"]);
      for (const note of ["to book", "terrace", "要预订", "(", "（"]) expect(text, path).not.toContain(note);
    }
  });

  it("leaves the note off a stop a traveler adds in the app", async () => {
    const add = await h.call("POST", "/api/stops/edits", { id: "se-notes000001", date: TODAY, action: "add", title: "Acrobats (to book)", kind: "activity", time: "19:00" }, BLAIR);
    expect(add.status).toBe(201);
    const { titles, text } = await titlesFor("/content/content.json");
    expect(titles).toContain("Acrobats");
    expect(text).not.toContain("to book");
  });

  it("a traveler still reads the note in the travelers' plan", async () => {
    const add = await h.call("POST", "/api/stops/edits", { id: "se-notes000002", date: TODAY, action: "add", title: "Acrobats (to book)", kind: "activity", time: "19:00" }, BLAIR);
    expect(add.status).toBe(201);
    const edits = (await h.call("GET", "/api/state", undefined, BLAIR)).json.stop_edits as { title?: string }[];
    expect(edits.map((e) => e.title)).toContain("Acrobats (to book)");
  });
});
