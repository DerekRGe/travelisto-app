/**
 * The audit as a test, so `npm test` and the check job fail on dead code, a test of dead code, a test no runner
 * collects, a duplicated test or one switched off (docs/development/testing.md). Fix the finding, or add it to
 * scripts/test-audit.allow.json with the reason.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { audit, CONDITIONAL_EXPECT_FIX, CORE_ROUTE_FIX, ENV_GATE_FIX, key, loadAllowed, PROJECT_SKIP_FIX, RUNNERS, UNTYPED_MOCK_FIX, VAGUE_STATUS_FIX } from "./test-audit";

const appDir = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(appDir, file), "utf8");

describe("the test and dead-code audit", () => {
  const all = audit(appDir);
  const allowed = loadAllowed(appDir);

  it("finds nothing new", () => {
    expect(all.filter((f) => !(key(f) in allowed)).map((f) => `${key(f)} (${f.detail})`)).toEqual([]);
  });

  it("has no allowance for a finding that is gone, and every allowance says why", () => {
    expect(Object.keys(allowed).filter((k) => !all.some((f) => key(f) === k))).toEqual([]);
    for (const [k, reason] of Object.entries(allowed)) expect(reason.trim().length, k).toBeGreaterThan(10);
  });

  it("knows the same test files as the three runners' configs", () => {
    const vitest = read("vitest.config.ts");
    for (const glob of ['"src/**/*.test.{ts,tsx}"', '"scripts/**/*.test.ts"', '"worker/**/*.test.ts"', '"worker/trip-db/**/*.test.ts"']) expect(vitest).toContain(glob);
    expect([...vitest.matchAll(/include: \[/g)]).toHaveLength(4); // three projects (the worker one leaves out worker/trip-db) and coverage
    expect(read("playwright.config.ts")).toContain('testDir: "./e2e"');
    const smoke = read("scripts/smoke/playwright.config.ts");
    expect(smoke).toContain('testDir: "."');
    expect(smoke).toContain('testMatch: "*.spec.ts"');
    expect(Object.keys(RUNNERS)).toEqual(["vitest", "e2e", "smoke"]);
  });
});

/** A made-up app folder holding one browser spec, audited on its own. */
function auditSpec(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "test-audit-"));
  try {
    mkdirSync(join(dir, "e2e"));
    writeFileSync(join(dir, "e2e", "sample.spec.ts"), source);
    return audit(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("a browser spec runs in one project by default (roadmap T.2)", () => {
  const spec = (skip: string, fixtures = "{ page }") => `import { test } from "@playwright/test";\ntest("a journey", async (${fixtures}, testInfo) => {\n  ${skip}\n  await page.goto("/");\n});\n`;

  it.each([
    ["the project's name", spec('test.skip(testInfo.project.name !== "desktop", "one project edits the trip");')],
    ["isMobile", spec('test.skip(isMobile, "the sidebar is the laptop\'s");', "{ page, isMobile }")],
    ["the browser", spec('test.skip(browserName !== "chromium", "reads IndexedDB directly");', "{ page, browserName }")],
    ["a name that holds the screen", spec('const desktop = !isMobile;\n  test.skip(desktop, "the tab bar is a phone thing");', "{ page, isMobile }")],
    ["a function of the fixtures, at the top of the file", `import { test } from "@playwright/test";\ntest.skip(({ isMobile }) => isMobile, "one laptop run is enough");\ntest("a journey", async ({ page }) => {\n  await page.goto("/");\n});\n`],
  ])("fails on a skip by %s, and names the tag to use instead", (_what, source) => {
    const found = auditSpec(source).filter((f) => f.rule === "project-skip");
    expect(found.map((f) => f.where)).toEqual([expect.stringMatching(/^e2e\/sample\.spec\.ts:\d+$/)]);
    expect(found[0].detail).toContain(PROJECT_SKIP_FIX);
    expect(PROJECT_SKIP_FIX).toMatch(/@laptop/);
    expect(PROJECT_SKIP_FIX).toMatch(/@layout/);
  });

  it("leaves a skip that depends on the trip's data alone", () => {
    expect(auditSpec(spec('test.skip((await page.locator("article").count()) < 2, "this city has fewer than two options");')).filter((f) => f.rule === "project-skip")).toEqual([]);
  });

  it("the two projects select by tag", () => {
    const config = read("playwright.config.ts");
    expect(config).toContain('{ name: "mobile", use: { ...devices["iPhone 13"] }, grepInvert: /@laptop/ }');
    expect(config).toContain('{ name: "desktop", use: { ...devices["Desktop Chrome"] }, grep: /@layout|@laptop/ }');
  });
});

describe("no script is filed as a browser spec (roadmap T.3)", () => {
  const spec = (top: string, skip: string) => `import { test } from "@playwright/test";\n${top}\ntest("evidence screenshots", async ({ page }) => {\n  ${skip}\n  await page.goto("/");\n});\n`;
  const found = (source: string) => auditSpec(source).filter((f) => f.rule === "env-gated-test");

  it.each([
    ["read in the condition", spec("", 'test.skip(!process.env.SHOT_DIR, "takes screenshots only when SHOT_DIR is set");')],
    ["held in a name", spec("const shotDir = process.env.SHOT_DIR;", 'test.skip(!shotDir, "takes screenshots only when SHOT_DIR is set");')],
    ["wrapped before it is held", spec("const shots = Boolean(process.env.SHOT_DIR);", 'test.skip(!shots, "takes screenshots only when SHOT_DIR is set");')],
    ["around the test itself", `import { test } from "@playwright/test";\nif (process.env.SHOT_DIR) {\n  test("evidence screenshots", async ({ page }) => {\n    await page.goto("/");\n  });\n}\n`],
  ])("fails on a test that runs only when an environment variable is set, %s", (_how, source) => {
    expect(found(source).map((f) => f.where)).toEqual([expect.stringMatching(/^e2e\/sample\.spec\.ts:\d+$/)]);
    expect(found(source)[0].detail).toBe(ENV_GATE_FIX);
    expect(ENV_GATE_FIX).toContain("app/scripts/");
  });

  it("leaves an optional screenshot inside a test that always runs alone", () => {
    expect(found(spec("", 'if (process.env.SHOT_DIR) await page.screenshot({ path: "x.png" });'))).toEqual([]);
  });
});

describe("a Worker test that checks a refusal names the status (roadmap V.1)", () => {
  /** A made-up app folder holding one Worker test, audited on its own. */
  function auditWorkerTest(check: string, file = "worker/sample.test.ts") {
    const dir = mkdtempSync(join(tmpdir(), "test-audit-"));
    try {
      mkdirSync(join(dir, "worker"));
      writeFileSync(join(dir, file), `import { expect, it } from "vitest";\nit("refuses", async () => {\n  const res = await call();\n  ${check}\n});\n`);
      return audit(dir).filter((f) => f.rule === "vague-status");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each([
    ["not 200", "expect(res.status).not.toBe(200);"],
    ["not 201", "expect(res.status).not.toBe(201);"],
    ["not 200, with a label", 'expect(res.status, "label").not.toBe(200);'],
    ["below 500", "expect(res.status).toBeLessThan(500);"],
    ["at least 400", "expect(res.status).toBeGreaterThanOrEqual(400);"],
    ["above 399", "expect(res.status).toBeGreaterThan(399);"],
    ["not 200, on an awaited call", 'expect((await fetch("/x")).status).not.toBe(200);'],
  ])("fails on a status checked as %s, and says to pin the exact one", (_what, check) => {
    const found = auditWorkerTest(check);
    expect(found.map((f) => f.where)).toEqual([expect.stringMatching(/^worker\/sample\.test\.ts:\d+$/)]);
    expect(found[0].detail).toContain(VAGUE_STATUS_FIX);
    expect(VAGUE_STATUS_FIX).toMatch(/401, 403, 404 or 409/);
  });

  it.each([
    ["an exact status", "expect(res.status).toBe(403);"],
    ["one of two named statuses", "expect([401, 403]).toContain(res.status);"],
    ["a success below 300", "expect(res.status).toBeLessThan(300);"],
    ["something that is not a status", "expect(res.body.length).not.toBe(0);"],
  ])("leaves %s", (_what, check) => {
    expect(auditWorkerTest(check)).toEqual([]);
  });

  it("looks at Worker tests only", () => {
    const dir = mkdtempSync(join(tmpdir(), "test-audit-"));
    try {
      mkdirSync(join(dir, "scripts"));
      writeFileSync(join(dir, "scripts", "sample.test.ts"), `import { expect, it } from "vitest";\nit("x", () => {\n  expect(res.status).not.toBe(200);\n});\n`);
      expect(audit(dir).filter((f) => f.rule === "vague-status")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("no assertion only some runs reach (roadmap V.2)", () => {
  /** A made-up app folder holding one Worker test, audited on its own. */
  function auditBody(body: string, header = "") {
    const dir = mkdtempSync(join(tmpdir(), "test-audit-"));
    try {
      mkdirSync(join(dir, "worker"));
      writeFileSync(join(dir, "worker", "sample.test.ts"), `import { expect, it } from "vitest";\n${header}\nit.each([["a", 1]])("x", async (name, n) => {\n${body}\n});\n`);
      return audit(dir).filter((f) => f.rule === "conditional-expect");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each([
    ["an if on a run's data", "const r = await call();\nif (r.status < 300) expect(r.id).toBe(1);"],
    ["an if with a block", "const r = await call();\nif (r.ok) {\n expect(r.id).toBe(1);\n}"],
    ["an if with an else that asserts nothing", "const r = await call();\nif (r.ok) expect(r.id).toBe(1);\nelse console.log(r);"],
    ["an if without a final else", "const r = await call();\nif (r.a) expect(1).toBe(1);\nelse if (r.b) expect(2).toBe(2);"],
    ["an && that skips the expect", "const r = await call();\nr.ok && expect(r.id).toBe(1);"],
    ["a loop over a list nothing shows is not empty", "const rows = await list();\nfor (const r of rows) expect(r.id).toBeDefined();"],
    ["a forEach over such a list", "const rows = await list();\nrows.forEach((r) => expect(r.id).toBeDefined());"],
    ["a loop over a call's result", "for (const r of await list()) expect(r.id).toBeDefined();"],
    ["a loop over page locators after an expect that only mentions page", 'await expect(page).toHaveURL(/x/);\nfor (const b of await page.locator("header button").all()) expect(b).toBeVisible();'],
    ["a loop over page locators after an expect on another locator", 'await expect(page.locator("h1")).toBeVisible();\nfor (const b of await page.locator("header button").all()) expect(b).toBeVisible();'],
  ])("fails on %s, and says how to fix it", (_what, body) => {
    const found = auditBody(body);
    expect(found.map((f) => f.where)).toEqual([expect.stringMatching(/^worker\/sample\.test\.ts:\d+$/)]);
    expect(found[0].detail).toContain(CONDITIONAL_EXPECT_FIX);
  });

  it.each([
    ["an if whose every branch asserts", "const r = await call();\nif (r.ok) expect(r.id).toBe(1);\nelse expect(r.code).toBe(409);"],
    ["an if with no assertion in it", "const r = await call();\nif (r.ok) console.log(r);\nexpect(r.id).toBe(1);"],
    ["a throw before the assertion", "const r = await call();\nif (!r.ok) throw new Error('no');\nexpect(r.id).toBe(1);"],
    ["a loop after an expect that names the list", "const rows = await list();\nexpect(rows.length).toBeGreaterThan(0);\nfor (const r of rows) expect(r.id).toBeDefined();"],
    ["a loop after an expect that the list is not empty", "const list = await call();\nexpect(list).not.toHaveLength(0);\nfor (const r of list) expect(r.id).toBeDefined();"],
    ["a loop over page locators after a count on the same locator", 'await expect(page.locator("header button")).toHaveCount(3);\nfor (const b of await page.locator("header button").all()) expect(b).toBeVisible();'],
    ["a loop over a literal list","for (const r of [1, 2]) expect(r).toBeGreaterThan(0);"],
    ["a loop over a literal table of this file", "for (const [k, v] of Object.entries(TABLE)) expect(v, k).toBeGreaterThan(0);"],
    ["an if on a row of a literal table", "for (const [k, v] of Object.entries(TABLE)) {\n if (k === 'a') expect(v).toBe(1);\n}"],
    ["an if on a parameter of it.each", "if (name === 'a') expect(n).toBe(1);"],
    ["an if on the project", "if (isMobile) expect(n).toBe(1);"],
    ["an if on the screen size", "if (page.viewportSize().width > 800) expect(n).toBe(1);"],
    ["an if on an environment variable", "if (process.env.X) expect(n).toBe(1);"],
  ])("leaves %s", (_what, body) => {
    expect(auditBody(body, "const TABLE = { a: 1, b: 2 };\nconst isMobile = process.env.M === '1';")).toEqual([]);
  });
});

describe("mocks of people, content and items have the real type (roadmap V.3)", () => {
  /** A made-up app folder holding one component test with the given lines, audited on its own. */
  function auditMocks(lines: string, file = "src/sample.test.tsx") {
    const dir = mkdtempSync(join(tmpdir(), "test-audit-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, file), `import { expect, it, vi } from "vitest";\nimport type { ContentMock, ItemsMock, PeopleMock } from "@/test/typed-mocks";\n${lines}\nit("x", () => {\n  expect(1).toBe(1);\n});\n`);
      return audit(dir).filter((f) => f.rule === "untyped-mock");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each([
    ["an object literal", 'vi.mock("@/lib/people", () => ({ usePeople: () => ({ readOnly: false }) }));'],
    ["an object literal in a block", 'vi.mock("@/lib/people", () => {\n  return { usePeople: () => ({}) };\n});'],
    ["an async factory spreading the real module", 'vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => ({}) }));'],
    ["a cast instead of a check", 'vi.mock("@/lib/people", () => ({ usePeople: () => ({}) }) as never);'],
    ["a factory held in a variable", 'const factory = () => ({ usePeople: () => ({}) });\nvi.mock("@/lib/people", factory);'],
    ["the content module", 'vi.mock("@/lib/content", () => ({ useContent: () => ({ data: {} }) }));'],
    ["the items module", 'vi.mock("@/lib/items", () => ({ useCities: () => [] }));'],
    ["a relative path", 'vi.mock("../lib/people", () => ({ usePeople: () => ({}) }));'],
    ["a hook that returns an unchecked literal in a checked factory", 'vi.mock("@/lib/people", () => ({ usePeople: () => ({ readOnly: false }) } satisfies PeopleMock));'],
    ["a doMock", 'vi.doMock("@/lib/people", () => ({ usePeople: () => ({}) }));'],
    ["one return typed and one not", 'vi.mock("@/lib/people", () => {\n  if (Math.random()) return { usePeople: () => ({}) } satisfies PeopleMock;\n  return { usePeople: () => ({}) };\n});'],
  ])("fails on %s, and says how to type it", (_what, lines) => {
    const found = auditMocks(lines);
    expect(found.map((f) => f.where)).toEqual([expect.stringMatching(/^src\/sample\.test\.tsx:\d+$/)]);
    expect(found[0].detail).toContain(UNTYPED_MOCK_FIX);
    expect(UNTYPED_MOCK_FIX).toContain("satisfies PeopleMock");
  });

  it.each([
    ["satisfies PeopleMock", 'vi.mock("@/lib/people", () => ({ usePeople: () => ({ readOnly: false } satisfies PeopleData) } satisfies PeopleMock));'],
    ["a hook that returns a variable", 'vi.mock("@/lib/people", () => ({ usePeople: () => people.value } satisfies PeopleMock));'],
    ["satisfies ContentMock", 'vi.mock("@/lib/content", () => ({ useContent: () => ({ data: {} } satisfies ContentResult) } satisfies ContentMock));'],
    ["satisfies ItemsMock", 'vi.mock("@/lib/items", () => ({ useCities: () => [] } satisfies ItemsMock));'],
    ["an async factory that spreads the real module and checks the result", 'vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => ({} satisfies PeopleData) } satisfies PeopleMock));'],
    ["a block whose return is checked", 'vi.mock("@/lib/people", () => {\n  const x = 1;\n  return { usePeople: () => ({ x } satisfies PeopleData) } satisfies PeopleMock;\n});'],
    ["a Partial of the real module", 'vi.mock("@/lib/people", () => ({ usePeople: () => ({} satisfies PeopleData) } satisfies Partial<typeof import("@/lib/people")>));'],
    ["a module the rule does not cover", 'vi.mock("@/lib/trip", () => ({ useTripDays: () => [] }));'],
    ["a function inside a checked factory that returns a block", 'vi.mock("@/lib/people", () => ({ usePeople: () => { return { a: 1 }; } } satisfies PeopleMock));'],
  ])("leaves %s", (_what, lines) => {
    expect(auditMocks(lines)).toEqual([]);
  });
});

describe("a core journey tests the server it names (roadmap V.4)", () => {
  const head = `import { test } from "@playwright/test";\n`;
  const core = (body: string) => `test("a journey", { tag: "@core" }, async ({ page }) => {\n${body}\n});\n`;
  const route = (address: string) => `  await page.route(${address}, (r) => r.continue());`;
  const hook = (address: string) => `test.beforeEach(async ({ page }) => {\n${route(address)}\n});\n`;
  const found = (source: string) => auditSpec(head + source).filter((f) => f.rule === "core-route");

  it.each([
    ["in the core test's body", core(route('"**/api/me"'))],
    ["on content.json", core(route('"**/content/content.json"'))],
    ["as a pattern", core(route("/\\/api\\/state(\\?|$)/"))],
    ["by a matcher function", core(route('(url) => url.pathname === "/api/trip/documents"'))],
    ["in a hook the core test runs under", hook('"**/api/me"') + core('  await page.goto("/");')],
    ["in a helper", `async function fake(page) {\n${route('"**/api/me"')}\n}\n` + core("  await fake(page);")],
    ["when the title carries the tag", `test("a journey @core", async ({ page }) => {\n${route('"**/api/me"')}\n});\n`],
  ])("fails on a route %s, and says how to fix it", (_what, source) => {
    const out = found(source);
    expect(out.map((f) => f.where)).toEqual(["e2e/sample.spec.ts"]);
    expect(out[0].detail).toContain(CORE_ROUTE_FIX);
    expect(CORE_ROUTE_FIX).toContain("scripts/test-audit.allow.json");
  });

  it.each([
    ["a route inside a test that is not core", core('  await page.goto("/");') + `test("another", async ({ page }) => {\n${route('"**/api/me"')}\n});\n`],
    ["a route on something that is not the server's", core(route('"**/maps/**"'))],
    ["a catch-all route", core(route("/.*/"))],
    ["a spec with no core journey", hook('"**/api/me"') + `test("a journey", async ({ page }) => {\n  await page.goto("/");\n});\n`],
  ])("leaves %s", (_what, source) => {
    expect(found(source)).toEqual([]);
  });
});
