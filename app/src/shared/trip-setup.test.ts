import { describe, expect, it } from "vitest";
import { ADDRESS_MAX, addressProblem, answersOf, normalLabel, profileFromSetup, setupFieldErrors, settingsFromSetup, shortNameOf, storagePrefixOf, symbolOf, TripSetupSchema } from "./trip-setup";
import { parseTripSettings } from "./trip-settings";

const valid = {
  name: "Ridge Walk",
  address: "ridge-walk",
  where: { country: "Portugal", places: ["Lisbon"] },
  when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" },
  timeZone: "Europe/Lisbon",
  currency: "EUR",
  languages: ["en"],
  pace: "balanced",
  budget: "moderate",
};
const parse = (over: Record<string, unknown> = {}) => TripSetupSchema.safeParse({ ...valid, ...over });
const errorsOf = (over: Record<string, unknown>) => {
  const r = parse(over);
  return r.success ? {} : setupFieldErrors(r.error);
};

describe("the setup form's schema", () => {
  it("takes a complete form and fills the optional parts", () => {
    const r = parse();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("a complete form should have parsed");
    expect(r.data).toMatchObject({ people: [], address: "ridge-walk" });
    expect(r.data.shortName).toBeUndefined();
    expect(r.data.notes).toBeUndefined();
  });

  it("reads the address in lower case without surrounding spaces", () => {
    const r = parse({ address: "  Ridge-Walk " });
    expect(r.success && r.data.address).toBe("ridge-walk");
  });

  it("names the field and the kind of problem, as a code the form puts in words", () => {
    expect(errorsOf({ name: "  " })).toEqual({ name: "required" });
    expect(errorsOf({ when: { kind: "dates", start: "2027-05-10", end: "2027-05-01" } })).toEqual({ "when.end": "end_before_start" });
    expect(errorsOf({ when: { kind: "dates", start: "2027-02-30", end: "2027-05-01" } })).toEqual({ "when.start": "date" });
    expect(errorsOf({ when: { kind: "dates", start: "2026-12-25", end: "2028-06-01" } })).toEqual({ "when.end": "too_long_a_trip" });
    expect(errorsOf({ when: { kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-08-01" } })).toEqual({ "when.windowEnd": "end_before_start" });
    expect(errorsOf({ timeZone: "Mars/Base" })).toEqual({ timeZone: "time_zone" });
    expect(errorsOf({ currency: "eur" })).toEqual({ currency: "currency" });
    expect(errorsOf({ currency: "EURO" })).toEqual({ currency: "currency" });
    expect(errorsOf({ languages: [] })).toEqual({ languages: "required" });
    expect(errorsOf({ languages: ["en", "en"] })).toEqual({ languages: "duplicate" });
    expect(errorsOf({ people: [{ email: "nope", name: "Dana" }] })).toEqual({ "people.0.email": "email" });
    expect(errorsOf({ people: [{ email: "a@example.com", name: "<b>" }] })).toEqual({ "people.0.name": "characters" });
    expect(errorsOf({ pace: "fast" })).toMatchObject({ pace: expect.any(String) });
    expect(errorsOf({ surprise: 1 })).toMatchObject({ form: expect.any(String) });
  });

  it("refuses the same person twice, by address or by name in any case, and more people than a trip's first invitations allow", () => {
    expect(
      errorsOf({
        people: [
          { email: "a@example.com", name: "Ann" },
          { email: "A@example.com", name: "ann" },
        ],
      }),
    ).toEqual({ "people.1.email": "duplicate", "people.1.name": "duplicate" });
    const many = Array.from({ length: 21 }, (_, i) => ({ email: `p${i}@example.com`, name: `P${i}` }));
    expect(errorsOf({ people: many })).toEqual({ people: "too_many" });
  });

  it("gives each person a role, a traveler unless said", () => {
    const r = parse({ people: [{ email: "a@example.com", name: "Ann" }, { email: "b@example.com", name: "Bo", role: "follower" }] });
    expect(r.success && r.data.people.map((p) => p.role)).toEqual(["traveler", "follower"]);
    expect(errorsOf({ people: [{ email: "a@example.com", name: "Ann", role: "emperor" }] })).toMatchObject({ "people.0.role": expect.any(String) });
  });
});

describe("the address", () => {
  it.each([
    ["ridge-walk", null],
    ["abc", null],
    ["a1b", null],
    ["x".repeat(ADDRESS_MAX), null],
    ["ab", "too_short"],
    ["", "too_short"],
    ["x".repeat(ADDRESS_MAX + 1), "too_long"],
    ["bad_label", "characters"],
    ["with space", "characters"],
    ["café-trip", "characters"],
    ["a.b.c", "characters"],
    ["-lead", "hyphen_edge"],
    ["trail-", "hyphen_edge"],
    ["a--b", "double_hyphen"],
    ["xn--mango", "double_hyphen"],
  ])("%s is %s", (label, problem) => {
    expect(addressProblem(label)).toBe(problem);
  });

  it("is read in lower case", () => {
    expect(normalLabel("  Ridge-WALK ")).toBe("ridge-walk");
    expect(addressProblem("Ridge-Walk")).toBeNull();
  });
});

describe("the settings made from the form", () => {
  const setup = (over: Record<string, unknown> = {}) => TripSetupSchema.parse({ ...valid, ...over });
  const now = new Date("2026-11-27T10:00:00Z");

  it("passes the settings schema, and takes everything it can from the answers", () => {
    const s = settingsFromSetup(setup({ shortName: "Ridge" }), now);
    expect(() => parseTripSettings(s)).not.toThrow();
    expect(s).toMatchObject({
      name: "Ridge Walk",
      shortName: "Ridge",
      country: "Portugal",
      storagePrefix: "ridgewalk",
      timeZone: "Europe/Lisbon",
      money: { localCurrency: "EUR", localSymbol: "€", defaultDisplayCurrency: "EUR" },
      languages: ["en"],
    });
  });

  it("leaves empty what a new trip cannot know yet, and nothing of any other trip", () => {
    const s = settingsFromSetup(setup(), now);
    expect(s.weatherCities).toEqual([]);
    expect(s.climate).toBeUndefined();
    expect(s.airports).toBeUndefined();
    expect(s.cityZones).toBeUndefined();
    expect(s.localScript).toBeNull();
    expect(s.map).toMatchObject({ app: "google", countryBounds: { south: -85, north: 85, west: -180, east: 180 } });
    expect(s.groupRules).toEqual({ proposalPassRule: "majority", stopEditScope: "any", afterTripEdits: "admin", postTripRuleFrom: "2026-11-27T10:00:00.000Z" });
  });

  it("gives fixed dates a fortnight of room either side, and unsure dates the window itself", () => {
    expect(settingsFromSetup(setup(), now).dates).toEqual({ start: "2027-05-01", end: "2027-05-10", windowStart: "2027-04-17", windowEnd: "2027-05-24" });
    const unsure = settingsFromSetup(setup({ when: { kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-15" } }), now);
    expect(unsure.dates).toEqual({ start: "2027-09-01", end: "2027-10-15", windowStart: "2027-09-01", windowEnd: "2027-10-15" });
  });

  it("makes a short name from a long one that fits, at a word", () => {
    expect(shortNameOf("Ridge Walk")).toBe("Ridge Walk");
    expect(shortNameOf("A very long name for one small trip")).toBe("A very long name for one");
    expect(shortNameOf("Supercalifragilisticexpialidocious trip")).toBe("Supercalifragilisticexpi");
    expect(settingsFromSetup(setup({ name: "A very long name for one small trip" }), now).shortName.length).toBeLessThanOrEqual(24);
  });

  it("makes a storage prefix of 2 to 12 letters or digits from the address", () => {
    expect(storagePrefixOf("ridge-walk")).toBe("ridgewalk");
    expect(storagePrefixOf("a-very-long-address-here")).toBe("averylongadd");
    expect(storagePrefixOf("a--")).toBe("trip");
  });

  it("every currency of the form has its own symbol", () => {
    for (const c of ["NZD", "AUD", "USD", "CAD", "CNY", "EUR", "GBP", "JPY"] as const) expect(() => settingsFromSetup(setup({ currency: c }), now)).not.toThrow();
  });

  it("takes any ISO 4217 currency, written with a short symbol where there is one and its code otherwise", () => {
    for (const c of ["MXN", "THB", "CHF", "ISK", "XTS"]) {
      const settings = settingsFromSetup(setup({ currency: c }), now);
      expect(settings.money).toMatchObject({ localCurrency: c, defaultDisplayCurrency: c });
      expect(settings.money.localSymbol.length).toBeLessThanOrEqual(6);
    }
    expect(symbolOf("EUR")).toBe("€");
    expect(symbolOf("XTS")).toBe("XTS ");
  });
});

describe("the answers kept for the first outline", () => {
  it("hold the people by name and role and never an address", () => {
    const s = TripSetupSchema.parse({ ...valid, notes: "  Quiet mornings. ", people: [{ email: "dana@example.com", name: "Dana", role: "traveler" }] });
    const a = answersOf(s, new Date("2026-11-27T10:00:00Z"));
    expect(a).toMatchObject({ version: 1, createdAt: "2026-11-27T10:00:00.000Z", name: "Ridge Walk", notes: "Quiet mornings.", people: [{ name: "Dana", role: "traveler" }], pace: "balanced", budget: "moderate" });
    expect(JSON.stringify(a)).not.toContain("example.com");
  });
});

describe("the trip's profile from the form (roadmap 5.5)", () => {
  const at = new Date("2026-11-27T10:00:00Z");
  it("drops the answers its conditions hide (roadmap 5.11): who drives without a car, rooms for one traveler", () => {
    const stale = { essentials: { driving: "shared" }, style: { gettingAround: "tours", rooms: "together" }, constraints: { mobility: "any", mobilityNote: "knee" } };
    const alone = profileFromSetup(TripSetupSchema.parse({ ...valid, profile: stale }), "acct-owner", at);
    expect([alone.essentials.driving, alone.style.rooms, alone.constraints.mobilityNote]).toEqual([null, null, "knee"]);
    const group = profileFromSetup(TripSetupSchema.parse({ ...valid, people: [{ email: "dana@example.com", name: "Dana", role: "traveler" }], profile: { ...stale, style: { gettingAround: "drive", rooms: "together" } } }), "acct-owner", at);
    expect([group.essentials.driving, group.style.rooms]).toEqual(["shared", "together"]);
  });
  it("folds in the pace, budget, notes and dates, and keeps the passports by account id or invited name, never an address", () => {
    const s = TripSetupSchema.parse({
      ...valid,
      notes: "Quiet mornings.",
      ownerNationalities: ["PT"],
      people: [
        { email: "dana@example.com", name: "Dana", role: "traveler", nationalities: ["ES", "FR"] },
        { email: "eli@example.com", name: "Eli", role: "follower" },
      ],
      profile: { interests: { top: ["food", "hiking"] }, essentials: { departureCities: ["Lisbon"], driving: "shared" }, style: { gettingAround: "drive" }, constraints: { hardNos: ["Night buses"] }, bigChange: { amount: 500, currency: "EUR" } },
    });
    const p = profileFromSetup(s, "acct-owner", at);
    expect(p).toMatchObject({
      version: 1,
      updatedAt: "2026-11-27T10:00:00.000Z",
      updatedBy: "acct-owner",
      essentials: { budget: "moderate", departureCities: ["Lisbon"], driving: "shared", region: null },
      interests: { top: ["food", "hiking"], extra: null },
      style: { pace: "balanced", bases: null },
      constraints: { notes: "Quiet mornings.", hardNos: ["Night buses"], food: [] },
      dateWindow: { earliest: "2027-05-01", latest: "2027-05-10", fixed: true },
      passports: [
        { person: "acct-owner", name: null, nationalities: ["PT"] },
        { person: null, name: "Dana", nationalities: ["ES", "FR"] },
      ],
      bigChange: { amount: 500, currency: "EUR" },
    });
    expect(JSON.stringify(p)).not.toContain("example.com");
    const unsure = profileFromSetup(TripSetupSchema.parse({ ...valid, when: { kind: "unsure", windowStart: "2027-09-01", windowEnd: "2027-10-01" } }), "acct-owner", at);
    expect(unsure.dateWindow).toEqual({ earliest: "2027-09-01", latest: "2027-10-01", fixed: false });
    expect(unsure.passports).toEqual([]);
  });

  it("refuses a fourth top interest, an interest not on the list, and a nationality that is not a country code", () => {
    expect(errorsOf({ profile: { interests: { top: ["food", "art", "hiking", "markets"] } } })).toEqual({ "profile.interests.top": "too_many" });
    expect(Object.keys(errorsOf({ profile: { interests: { top: ["a-named-place"] } } }))).toEqual(["profile.interests.top.0"]);
    expect(errorsOf({ ownerNationalities: ["Portugal"] })).toEqual({ "ownerNationalities.0": "country" });
    expect(errorsOf({ ownerNationalities: ["PT", "PT"] })).toEqual({ ownerNationalities: "duplicate" });
    expect(Object.keys(errorsOf({ profile: { passportNumber: "X1" } }))).toEqual(["profile"]);
  });
});
