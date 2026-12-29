import { describe, expect, it } from "vitest";
import { familyJson, familyLeaks, familyPlan, familyProblems, withDoneDetours, withPeopleNames, withoutTravelersNote } from "./family-plan";
import {
  Destination,
  Experience,
  FamilyDestination,
  FamilyExperience,
  FamilyHotel,
  FamilyLeg,
  FamilyPlace,
  FamilyRestaurant,
  FamilyShop,
  Hotel,
  Place,
  Restaurant,
  Shop,
  TransportLeg,
  type ContentBundle,
} from "./schema";

const bundle = {
  generatedAt: "t",
  trip: { start: "2026-11-08", end: "2026-11-21", travelers: ["Alex"], overviewHtml: "<p>A$4000</p>" },
  destinations: [{ id: "bj", summary: "booked", weather_note: "x" }],
  hotels: [
    { id: "h1", status: "chosen", name_en: "Inn", address_local: "北京", room_type: "booked by Casey", check_in: "2026-11-08", phone: "+86 1" },
    { id: "h2", status: "suggested", name_en: "Other" },
  ],
  restaurants: [{ id: "r1", status: "chosen", name_en: "Duck", notes: "¥300 pp", book_by: "2026-11-03" }],
  shopping: [],
  experiences: [],
  transport: [
    { id: "t1", status: "chosen", kind: "hsr", number: "G1", notes: "Car 5 seat 3A", class: "first" },
    { id: "t2", status: "chosen", kind: "transfer" },
    { id: "t3", status: "rejected", kind: "flight" },
  ],
  places: [{ id: "pl-pek", kind: "airport", name_en: "PEK", notes: "booked" }],
  prepTasks: [{ id: "x" }],
  prepTips: [{ id: "y" }],
  images: { r1: { file: "a" }, gone: { file: "b" } },
  days: [
    {
      date: "2026-11-10", city: "northgate", title: "Day", status: "booked", html: "<p>¥100</p>", path: "p",
      stops: [
        { time: "08:00", title: "Taxi", kind: "transport", ref: "t2", travel: "¥30" },
        { time: "09:00", title: "G1 train (booked, 1st class)", kind: "transport", ref: "t1", notes: "Seat 3A" },
        { time: "12:00", title: "Lunch", kind: "meal", ref: "r1", travel: "Taxi ¥12" },
        { time: "18:00", title: "Lands", kind: "transport", ref: "pl-pek" },
      ],
    },
  ],
  changesets: [{ id: "c" }],
  budget: { rows: [{ item: "x" }], summaryHtml: "x" },
  pages: [{ slug: "a" }],
} as unknown as ContentBundle;

describe("familyPlan", () => {
  const plan = familyPlan(bundle);
  const json = JSON.stringify(plan);

  it("sends no booking detail, price or notes", () => {
    for (const secret of ["¥", "seat", "Seat", "booked", "room_type", "A$", "book_by", "first", "+86"]) expect(json).not.toContain(secret);
  });

  it("keeps a chosen hotel's name and address, and only decided items", () => {
    expect(plan.hotels).toEqual([{ id: "h1", status: "chosen", name_en: "Inn", address_local: "北京", check_in: "2026-11-08" }]);
    expect(Object.keys(plan.images)).toEqual(["r1"]);
    expect(plan.transport.map((l) => l.id)).toEqual(["t1"]);
  });

  it("keeps flights, trains, sights and meals, and drops taxis", () => {
    expect(plan.days[0].stops.map((s) => s.title)).toEqual(["G1 train", "Lunch", "Lands"]);
    expect(plan.days[0].html).toBe("");
  });

  it("leaves the travelers' note off every stop's title (O-F34)", () => {
    const day = { ...bundle.days[0], stops: [{ time: "10:00", title: "Coast tour (to book)", kind: "activity" }, { time: "19:00", title: "Dinner: Kai (seafood platter)", kind: "meal" }, { time: "20:00", title: "(free evening)", kind: "activity" }] };
    expect(familyPlan({ ...bundle, days: [day] } as ContentBundle).days[0].stops.map((s) => s.title)).toEqual(["Coast tour", "Dinner: Kai", "(free evening)"]);
    expect(withoutTravelersNote("Temple （要预订）")).toBe("Temple");
    expect(withoutTravelersNote("G1 train (booked, 1st class)")).toBe("G1 train");
    expect(withoutTravelersNote("Lunch")).toBe("Lunch");
  });

  it("keys optional stops without the word, and serves only the ones marked Went", () => {
    const day = { ...bundle.days[0], stops: [...bundle.days[0].stops, { time: "15:00", title: "The Roof (optional)", kind: "sight" }, { title: "Optional: Market", kind: "activity", optional: true }] };
    const p = familyPlan({ ...bundle, days: [day] } as ContentBundle);
    expect(p.days[0].stops.slice(-2)).toEqual([
      { time: "15:00", title: "The Roof", kind: "sight", key: "2026-11-10~n4", optional_key: "2026-11-10~n4" },
      { title: "Market", kind: "activity", key: "2026-11-10~n5", optional_key: "2026-11-10~n5" },
    ]);
    expect(familyProblems(JSON.parse(JSON.stringify(p))).filter((x) => x.startsWith("$.days"))).toEqual([]);
    const served = withDoneDetours(p, new Set(["2026-11-10~n4"])) as ContentBundle;
    expect(served.days[0].stops.map((s) => s.title)).toEqual(["G1 train", "Lunch", "Lands", "The Roof"]);
    expect(JSON.stringify(served)).not.toContain("optional_key");
    expect(JSON.stringify(served)).not.toContain('"key"');
    expect((withDoneDetours(p, new Set()) as ContentBundle).days[0].stops).toHaveLength(3);
  });

  it("a stop the travelers marked optional leaves family's day until it is marked Went; one made part of the day joins it", () => {
    const day = { ...bundle.days[0], stops: [...bundle.days[0].stops, { time: "15:00", title: "The Roof (optional)", kind: "sight" }] };
    const p = familyPlan({ ...bundle, days: [day] } as ContentBundle);
    const at = "2026-11-09T01:00:00Z";
    const mark = (stop_key: string, optional: boolean, id: string) => ({ id, date: "2026-11-10", action: "optional" as const, stop_key, optional, set_by: "Alex", set_at: at });
    const lunch = p.days[0].stops.find((s) => s.title === "Lunch") as unknown as { key: string };
    const served = withDoneDetours(p, new Set(), [], new Set(), [mark(lunch.key, true, "se-aaaaaa1"), mark("2026-11-10~n4", false, "se-aaaaaa2")]) as ContentBundle;
    expect(served.days[0].stops.map((s) => s.title)).toEqual(["G1 train", "Lands", "The Roof"]);
    expect(JSON.stringify(served)).not.toContain('"optional"');
    // Marked Went: it is part of the day again for family.
    const went = withDoneDetours(p, new Set([lunch.key]), [], new Set(), [mark(lunch.key, true, "se-aaaaaa1")]) as ContentBundle;
    expect(went.days[0].stops.map((s) => s.title)).toEqual(["G1 train", "Lunch", "Lands"]);
  });

  it("a block keeps its range and its places' names (undecided shops too, never a rejected one); their rows and every note stay out", () => {
    const shopping = [
      { id: "s1", status: "suggested", name_en: "Tagi", kind: "store", notes: "¥200 tote", what: "x" },
      { id: "s2", status: "chosen", name_en: "Jellycat", kind: "store", city: "eastport" },
      { id: "s3", status: "rejected", name_en: "Gone", kind: "store" },
    ];
    const day = { ...bundle.days[0], stops: [...bundle.days[0].stops, { time: "13:00", end: "18:00", title: "Shopping · Anfu Road", kind: "shopping", refs: ["s1", "s2", "s3"], notes: "budget ¥500" }] };
    const p = familyPlan({ ...bundle, shopping, days: [day] } as unknown as ContentBundle);
    expect(p.days[0].stops.at(-1)).toEqual({ time: "13:00", end: "18:00", title: "Shopping · Anfu Road", kind: "shopping", places: ["Tagi", "Jellycat"], key: "2026-11-10~n4" });
    // Only the chosen shop's row goes, as before.
    expect(p.shopping.map((s) => s.id)).toEqual(["s2"]);
    expect(JSON.stringify(p)).not.toContain("¥");
    expect(familyProblems(JSON.parse(JSON.stringify(p))).filter((x) => x.startsWith("$.days"))).toEqual([]);
    // A range changed in the app reaches family; a price in a place's name is caught by the net.
    const k = "2026-11-10~n4";
    const edits = [{ id: "se-a00002", date: "2026-11-10", action: "retime" as const, stop_key: k, time: "14:00", end_time: "17:00", set_by: "Blair", set_at: "2026-11-10T01:00:00Z" }];
    const served = withDoneDetours(p, new Set(), [], new Set(), edits) as ContentBundle;
    expect(served.days[0].stops.find((s) => s.title.startsWith("Shopping"))).toMatchObject({ time: "14:00", end: "17:00", places: ["Tagi", "Jellycat"] });
    expect(familyLeaks({ days: [{ stops: [{ places: ["Tote bags ¥80"] }] }] })).toHaveLength(1);
  });

  it("serves each day in the order the travelers saved, keyed on the full day", () => {
    const p = familyPlan(bundle);
    const keys = p.days[0].stops.map((s) => (s as unknown as { key: string }).key);
    const order = { date: p.days[0].date, stop_keys: [keys[2], ...keys.slice(0, 2)], set_by: "Blair", set_at: "2026-11-10T08:00:00Z" };
    const served = withDoneDetours(p, new Set(), [order]) as ContentBundle;
    expect(served.days[0].stops.map((s) => s.title)).toEqual(["Lands", "G1 train", "Lunch"]);
    // Written into the day file by a later build: the file's order wins.
    expect((withDoneDetours(p, new Set(), [{ ...order, applied_at: "2000-01-01T00:00:00Z" }]) as ContentBundle).days[0].stops.map((s) => s.title)).toEqual(["G1 train", "Lunch", "Lands"]);
  });

  it("flags risky free text", () => {
    expect(familyLeaks(plan)).toEqual([]);
    expect(familyLeaks({ ...plan, days: [{ ...plan.days[0], title: "Tickets ¥50" }] })).toEqual(["$.days.0.title: Tickets ¥50"]);
  });
});

/** Every column of a source row set to a sentinel, the family's columns clean, plus a column nobody has heard of. */
type Shaped = { shape: Record<string, unknown> };
const seeded = (source: unknown, contract: Shaped, row: Record<string, unknown>) => ({
  ...Object.fromEntries(Object.keys((source as Shaped).shape).map((k) => [k, `SENTINEL_${k}`])),
  ...Object.fromEntries(Object.keys(contract.shape).map((k) => [k, "fine"])),
  lat: 1,
  lng: 2,
  ...row,
  mock_new_private: "SENTINEL_new",
});
const coords = { from_lat: 1, from_lng: 2, to_lat: 3, to_lng: 4 };

const seededBundle = () => {
  const rows = (status: string) => ({
    destination: seeded(Destination, FamilyDestination, { id: `dest-${status}`, status, order: 1, nights: 2 }),
    hotel: seeded(Hotel, FamilyHotel, { id: `h-${status}`, status }),
    restaurant: seeded(Restaurant, FamilyRestaurant, { id: `r-${status}`, status }),
    shop: seeded(Shop, FamilyShop, { id: `s-${status}`, status }),
    experience: seeded(Experience, FamilyExperience, { id: `e-${status}`, status }),
    leg: seeded(TransportLeg, FamilyLeg, { ...coords, id: `t-${status}`, status, kind: "hsr" }),
  });
  const list = ["chosen", "suggested", "shortlisted", "rejected"].map(rows);
  return {
    generatedAt: "t",
    trip: { start: "a", end: "b", travelers: ["Alex"], overviewHtml: "SENTINEL_overview", mock_new_private: "SENTINEL_new" },
    destinations: list.map((r) => r.destination),
    hotels: list.map((r) => r.hotel),
    restaurants: list.map((r) => r.restaurant),
    shopping: list.map((r) => r.shop),
    experiences: list.map((r) => r.experience),
    transport: list.map((r) => r.leg),
    places: [
      seeded(Place, FamilyPlace, { id: "pl-air", city: "northgate", kind: "airport" }),
      seeded(Place, FamilyPlace, { id: "pl-used", city: "northgate", kind: "area" }),
      seeded(Place, FamilyPlace, { id: "pl-pickup", city: "northgate", kind: "pickup" }),
      seeded(Place, FamilyPlace, { id: "pl-dropped-city", city: "suggested", kind: "station" }),
      // A place that was retired (#131): gone from the family plan, whatever its kind.
      { ...seeded(Place, FamilyPlace, { id: "pl-retired", city: "northgate", kind: "airport" }), status: "rejected", reason: "No longer used" },
      // An event's typed address, made a place by triage: travelers only, even though a stop uses it.
      { ...seeded(Place, FamilyPlace, { id: "pl-home", city: "northgate", kind: "other" }), private: "yes" },
    ],
    prepTasks: [{ id: "SENTINEL_prep" }],
    prepTips: [{ id: "SENTINEL_tip" }],
    images: {
      "r-chosen": { file: "abc", credit: "Photo: Jane", license: "CC BY 2.0", license_url: "https://cc.example/by/2.0", modifications: "Resized", title: "A", mock_new_private: "SENTINEL_new" },
      "r-rejected": { file: "SENTINEL_image" },
    },
    days: [
      {
        date: "2026-11-10", city: "northgate", title: "A day", summary: "A walk", weather: "Cold", overnight: "h-chosen", status: "booked",
        html: "<p>SENTINEL_html</p>", path: "itinerary/days/2026-11-10.md", mock_new_private: "SENTINEL_new",
        stops: [
          { time: "09:00", title: "Lunch", kind: "meal", ref: "r-chosen", notes: "SENTINEL_notes", travel: "SENTINEL_travel", mock_new_private: "SENTINEL_new" },
          { time: "10:00", title: "Maybe", kind: "meal", ref: "r-suggested" },
          { time: "11:00", title: "Walk", kind: "sight", ref: "pl-used" },
          { time: "12:00", title: "Train (booked, 1st class)", kind: "transport", ref: "t-chosen" },
          { time: "18:00", title: "Potluck", kind: "activity", ref: "pl-home" },
        ],
      },
    ],
    changesets: [{ id: "SENTINEL_changeset" }],
    budget: { rows: [{ item: "SENTINEL_budget" }], summaryHtml: "SENTINEL_budget" },
    pages: [{ slug: "SENTINEL_page" }],
  } as unknown as ContentBundle;
};

describe("the family contract", () => {
  const source = seededBundle();
  const text = familyJson(source);
  const parsed = JSON.parse(text);

  it("lets no excluded field, new field or undecided row through", () => {
    expect(text).not.toContain("SENTINEL");
    expect(text).not.toContain("mock_new_private");
    for (const key of ["reason", "source", "suggested_by", "decided_on", "weather_note"]) expect(text).not.toContain(`"${key}":`);
    for (const status of ["suggested", "shortlisted", "rejected"]) expect(text).not.toContain(`"status":"${status}"`);
    for (const list of ["destinations", "hotels", "restaurants", "shopping", "experiences", "transport"]) expect(parsed[list]).toHaveLength(1);
  });

  it("still carries what family pages read", () => {
    expect(parsed.destinations[0]).toMatchObject({ id: "dest-chosen", name_en: "fine", name_local: "fine", order: 1, arrive: "fine", depart: "fine", nights: 2 });
    expect(parsed.hotels[0]).toMatchObject({ name_en: "fine", address_local: "fine", check_in: "fine" });
    expect(parsed.days[0].stops.map((s: { title: string }) => s.title)).toEqual(["Lunch", "Maybe", "Walk", "Train", "Potluck"]);
    expect(Object.keys(parsed.images)).toEqual(["r-chosen"]);
    // Family see the whole attribution: a licence needs its link and the note that we changed the photo.
    expect(parsed.images["r-chosen"]).toMatchObject({ license: "CC BY 2.0", license_url: "https://cc.example/by/2.0", modifications: "Resized", title: "A" });
  });

  it("keeps stations, airports and places on the plan, and no ref to what family don't get", () => {
    expect(parsed.places.map((p: { id: string }) => p.id).sort()).toEqual(["pl-air", "pl-used"]);
    expect(parsed.days[0].stops[0].ref).toBe("r-chosen");
    expect(parsed.days[0].stops[1].ref).toBeUndefined();
    // A private place (an event's address): neither the place nor the stop's link to it.
    expect(parsed.days[0].stops.at(-1)).toMatchObject({ time: "18:00", title: "Potluck", kind: "activity" });
    expect(parsed.days[0].stops.at(-1)).not.toHaveProperty("ref");
    expect(parsed.places.map((p: { id: string }) => p.id)).not.toContain("pl-home");
    expect(parsed.places.map((p: { id: string }) => p.id)).not.toContain("pl-retired");
  });

  it("rejects a family file with an unknown field or an undecided row", () => {
    expect(familyProblems(parsed)).toEqual([]);
    const tamper = (f: (p: typeof parsed) => void) => {
      const copy = JSON.parse(text);
      f(copy);
      return familyProblems(copy);
    };
    expect(tamper((p) => (p.destinations[0].reason = "no"))).not.toEqual([]);
    expect(tamper((p) => (p.destinations[0].status = "rejected"))).not.toEqual([]);
    expect(tamper((p) => (p.hotels[0].phone = "1"))).not.toEqual([]);
    expect(tamper((p) => (p.trip.overviewHtml = "<p>x</p>"))).not.toEqual([]);
    expect(tamper((p) => (p.mock_new_private = "x"))).not.toEqual([]);
    expect(tamper((p) => p.pages.push({ slug: "x" }))).not.toEqual([]);
  });

  it("rejects a price in every readable field, and an HTML comment in any string", () => {
    const edit = (f: (p: typeof parsed) => void) => {
      const copy = JSON.parse(text);
      f(copy);
      return familyProblems(copy);
    };
    const price = "Tickets ¥999";
    const fields: ((p: typeof parsed) => void)[] = [
      (p) => (p.days[0].title = price),
      (p) => (p.days[0].summary = price),
      (p) => (p.days[0].weather = price),
      (p) => (p.days[0].stops[0].title = price),
      (p) => (p.hotels[0].area = price),
      (p) => (p.hotels[0].address_local = price),
      (p) => (p.restaurants[0].cuisine = price),
      (p) => (p.transport[0].from_place = price),
      (p) => (p.transport[0].duration = price),
    ];
    for (const f of fields) expect(edit(f), f.toString()).not.toEqual([]);
    const summary = edit((p) => (p.days[0].summary = "We split the dinner three ways <!-- travelers-only -->"));
    expect(summary.join()).toContain("itinerary/days/2026-11-10.md");
    expect(summary.join()).toContain("$.days.0.summary");
    expect(edit((p) => (p.images["r-chosen"].credit = "x <!-- note -->"))).not.toEqual([]);
  });

  it("lets ordinary words, local names, URLs and ids through the net", () => {
    const fine = ["Best seats are on the left side of the train", "Fully booked on weekends", "Asientos del teatro", "Mount Test", "State Highway 8 to Porto", "Book by phone or online", "$ signs on the menu"];
    for (const t of fine) expect(familyLeaks({ days: [{ title: t, summary: t, stops: [{ title: t }] }] }), t).toEqual([]);
    expect(familyLeaks({ images: { a: { source_url: "https://x.org/window-seat-on-train-¥50.jpg" } }, hotels: [{ id: "seat-3a-¥50" }] })).toEqual([]);
  });

  it("catches the clear price and booking patterns", () => {
    for (const t of ["¥ 300 pp", "NZ$99", "NZ$ 99", "NZD 99", "99 NZD", "Tickets 50 AUD", "A$40", "US$12", "Car 5 seat 3A", "Seat 12", "Asiento 3A", "Booked by Casey", "Reservado por Blair", "book by 11-03", "Non-refundable", "No reembolsable", "Confirmation number XYZ", "+64 21 123 4567"])
      expect(familyLeaks({ title: t }), t).not.toEqual([]);
  });

  it("throws rather than return a file with a leak in free text that passes through", () => {
    const leaky = (edit: (b: ContentBundle) => void) => {
      const b = seededBundle();
      edit(b);
      return () => familyJson(b);
    };
    expect(leaky((b) => (b.days[0].title = "¥999 pp"))).toThrow(/family plan rejected/);
    expect(leaky((b) => (b.days[0].summary = "Seat 3A booked"))).toThrow();
    expect(leaky((b) => (b.days[0].weather = "non-refundable"))).toThrow();
    expect(leaky((b) => (b.days[0].stops[0].title = "A$40"))).toThrow();
    expect(leaky((b) => (b.hotels[0].area = "+86 10 1234 5678"))).toThrow();
  });
});

describe("the people in the followers' file", () => {
  const plan = {
    transport: [{ id: "a", travelers: "all" }, { id: "b", travelers: "id-b+id-c" }, { id: "c", travelers: "id-b+id-gone" }],
    days: [{ date: "2027-02-10", stops: [{ title: "Walk" }, { title: "Tea", group: "id-b+id-c" }, { title: "Pier", group: "id-gone" }] }],
    hotels: [{ id: "h" }],
  };
  const lookup = (id: string) => ({ "id-b": "Blair", "id-c": "Casey" })[id];

  it("is served with the names of the request: the ids stay out, an id nobody knows is the neutral word, the rest is untouched", () => {
    const served = withPeopleNames(plan, lookup, "someone") as typeof plan;
    expect(served.transport.map((l) => l.travelers)).toEqual(["all", "Blair, Casey", "Blair, someone"]);
    expect(served.days[0].stops.map((s) => (s as { group?: string }).group)).toEqual([undefined, "Blair, Casey", "someone"]);
    expect(served.hotels).toEqual(plan.hotels);
    expect(JSON.stringify(served)).not.toMatch(/id-[bc]|id-gone/);
    expect(plan.transport[1].travelers).toBe("id-b+id-c");
  });

  it("serves an uploaded photo's uploader by name (roadmap O.9), never the id", () => {
    const withPhoto = { ...plan, images: { walk: { file: "fedcba987654", uploaded_by: "id-b" }, pier: { file: "0123456789ab", credit: "Photo: A" }, gone: { file: "111111111111", uploaded_by: "id-gone" } } };
    const served = withPeopleNames(withPhoto, lookup, "someone") as typeof withPhoto;
    expect(served.images.walk.uploaded_by).toBe("Blair");
    expect(served.images.gone.uploaded_by).toBe("someone");
    expect(served.images.pier).toEqual(withPhoto.images.pier);
    expect(withPhoto.images.walk.uploaded_by).toBe("id-b");
  });

  it("follows a rename on the next answer, and passes an unknown shape through", () => {
    const renamed = (id: string) => (id === "id-b" ? "Bea" : lookup(id));
    expect((withPeopleNames(plan, renamed, "someone") as typeof plan).transport[1].travelers).toBe("Bea, Casey");
    expect(withPeopleNames(null, lookup, "someone")).toBeNull();
    expect(withPeopleNames({ other: 1 }, lookup, "someone")).toEqual({ other: 1 });
  });
});

describe("familyPlan: the flights there and back for the whole-trip map", () => {
  const flight = {
    id: "out",
    status: "chosen",
    kind: "flight",
    travelers: "all",
    date: "2027-02-07",
    arrive_date: "2027-02-08",
    from_city: "faraway",
    to_city: "lisbon",
    from_place: "Faraway Airport (FAR)",
    to_place: "Test Airport (TST)",
    from_lat: 44.53,
    from_lng: -36.16,
    to_lat: 38.62,
    to_lng: -8.32,
    depart_time: "22:00",
    arrive_time: "18:00",
    segments: "TT1 FAR 22:00 → TST 18:00+1",
    class: "Business",
    price_local_pp: "1200",
    notes: "Seat 3A, confirmation ABC123",
    on_sale: "2026-10-01",
  };
  const plan = familyPlan({ ...bundle, transport: [flight] } as unknown as ContentBundle);
  const leg = plan.transport[0] as unknown as Record<string, unknown>;

  it("carries what the map needs: where each end is, the times and who flies", () => {
    for (const k of ["from_city", "to_city", "from_place", "to_place", "from_lat", "from_lng", "to_lat", "to_lng", "date", "arrive_date", "depart_time", "arrive_time", "segments", "travelers"] as const)
      expect(leg[k]).toEqual(flight[k]);
  });
  it("and nothing private: no class, price, notes or sale date", () => {
    for (const k of ["class", "price_local_pp", "notes", "on_sale"]) expect(leg).not.toHaveProperty(k);
    expect(JSON.stringify(plan)).not.toContain("ABC123");
  });
});
