/**
 * The deployment's photo rule at the plan's door (roadmap O.9, src/shared/photo-rule.ts): `PUT /api/plan/images/:id` and the routine's
 * `/api/triage/plan/images/:id` take an uploaded or openly licensed photo under either setting, a credited one only under
 * PHOTO_RULE=credited, and a credited photo already stored stays and can be corrected whatever the setting.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const TRIAGE = { triage: true };
const item = () => fixture.items.restaurants.rows[0].id;

const credited = (id: string) => ({ id, file: "0123456789ab", credit: "Photo: Example Guide", source_url: "https://example.test/page", permission: "credited", checked_on: "2026-12-03" });
const open = (id: string) => ({
  id,
  file: "abcdefabcdef",
  credit: "Photo: A. Person / Wikimedia Commons",
  license: "CC BY-SA 4.0",
  license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
  creator: "A. Person",
  source_url: "https://commons.wikimedia.org/wiki/File:Example.jpg",
  modifications: "Resized, cropped and converted to WebP",
  permission: "open-license",
  evidence: "Commons file page metadata: CC BY-SA 4.0",
  checked_on: "2026-12-08",
});
const uploaded = (id: string, by: string) => ({ id, file: "fedcba987654", permission: "uploaded", uploaded_by: by, checked_on: "2026-12-08" });
const put = (row: { id: string } & Record<string, string>, who: object = TRIAGE) => h.call("PUT", `/api/${"triage" in who ? "triage/" : ""}plan/images/${row.id}`, { data: row }, who);

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PHOTO_RULE = undefined;
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBeLessThan(300);
});

describe("PHOTO_RULE unset: the default, open", () => {
  it("refuses a new credited photo, from the routine and from a person, saying which setting would take it", async () => {
    for (const who of [TRIAGE, ALEX]) {
      const r = await put(credited(item()), who);
      expect(r.status, r.text).toBe(400);
      expect((r.json as { problems: string[] }).problems.join(" ")).toMatch(/PHOTO_RULE=credited/);
    }
  });

  it("takes an openly licensed photo, and refuses one without its credit", async () => {
    expect((await put(open(item()))).status).toBeLessThan(300);
    const { credit: _c, ...bare } = open(fixture.items.experiences.rows[0].id);
    const r = await put(bare);
    expect(r.status).toBe(400);
    expect((r.json as { problems: string[] }).problems.join(" ")).toMatch(/^credit:/);
  });

  it("takes a person's upload recorded as theirs, and refuses one recorded as somebody else's", async () => {
    const r = await put(uploaded(item(), h.id("Blair")), BLAIR);
    expect(r.status, r.text).toBeLessThan(300);
    const stored = JSON.parse((await h.tripDb.prepare("SELECT data FROM plan_images WHERE item_id=?").bind(item()).first<{ data: string }>())!.data);
    expect(stored).toMatchObject({ permission: "uploaded", uploaded_by: h.id("Blair") });
    const other = await put(uploaded(item(), h.id("Alex")), BLAIR);
    expect(other.status).toBe(400);
    expect((other.json as { problems: string[] }).problems.join(" ")).toMatch(/recorded as yours/);
  });

  it("keeps a credited photo stored before, and lets its credit be corrected; changing its file is a new photo", async () => {
    h.env.PHOTO_RULE = "credited";
    expect((await put(credited(item()))).status).toBeLessThan(300);
    h.env.PHOTO_RULE = undefined;
    expect((await put({ ...credited(item()), credit: "Photo: Example Guide (corrected)" })).status).toBeLessThan(300);
    expect((await put({ ...credited(item()), file: "111111111111" })).status).toBe(400);
    // And it still publishes: a stored record is valid whatever the setting.
    const check = await h.call("POST", "/api/plan/check", {}, ALEX);
    expect((check.json as { errors: string[] }).errors.filter((e) => e.includes("images"))).toEqual([]);
  });
});

describe("PHOTO_RULE=credited: the 2026-12-03 rule, as before", () => {
  it("takes a credited photo, an openly licensed one and an upload", async () => {
    h.env.PHOTO_RULE = "credited";
    expect((await put(credited(item()))).status).toBeLessThan(300);
    expect((await put(open(item()))).status).toBeLessThan(300);
    expect((await put(uploaded(item(), h.id("Blair")), BLAIR)).status).toBeLessThan(300);
  });
});

describe("replacing the whole plan meets the same door", () => {
  const withPhoto = (row: Record<string, string>): PlanSource => ({ ...fixture, images: { ...fixture.images, rows: [...fixture.images.rows, row] } });
  const replace = (source: PlanSource, who: object = ALEX) => h.call("PUT", "/api/plan/source", source, who);

  it("refuses a new photo the rule does not take, and an upload recorded as somebody else's", async () => {
    const r = await replace(withPhoto(credited(item())));
    expect(r.status, r.text).toBe(400);
    expect((r.json as { problems: string[] }).problems.join(" ")).toMatch(/PHOTO_RULE=credited/);
    const other = await replace(withPhoto(uploaded(item(), h.id("Blair"))));
    expect(other.status).toBe(400);
    expect((other.json as { problems: string[] }).problems.join(" ")).toMatch(/recorded as yours/);
    expect((await replace(withPhoto(uploaded(item(), "ghost:nobody")))).status).toBe(400);
    expect((await replace(withPhoto(open(item())))).status).toBeLessThan(300);
  });

  it("lets a photo already stored pass unchanged, even where the rule would no longer take it", async () => {
    h.env.PHOTO_RULE = "credited";
    expect((await replace(withPhoto(credited(item())))).status).toBeLessThan(300);
    h.env.PHOTO_RULE = undefined;
    expect((await replace(withPhoto(credited(item())))).status).toBeLessThan(300);
    expect((await replace(withPhoto({ ...credited(item()), file: "111111111111" }))).status).toBe(400);
  });
});

describe("the draft says which rule applies", () => {
  it("GET /plan/draft carries photo_rule for scripts/images.ts", async () => {
    expect(((await h.call("GET", "/api/triage/plan/draft", undefined, TRIAGE)).json as { photo_rule: string }).photo_rule).toBe("open");
    h.env.PHOTO_RULE = "credited";
    expect(((await h.call("GET", "/api/triage/plan/draft", undefined, TRIAGE)).json as { photo_rule: string }).photo_rule).toBe("credited");
  });
});
