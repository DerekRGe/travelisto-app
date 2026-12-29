/** The language setting: saved per person, returned by /api/me, settable by family members too. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  // Adding family rewrites the Access group; nothing leaves the test.
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ success: true, result: {} }));
});

describe("language setting", () => {
  it("is null until chosen, then follows the person", async () => {
    expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json.lang).toBeNull();
    const put = await h.call("PUT", "/api/me/prefs", { lang: "es-MX" }, { as: "blair@example.com" });
    expect(put.status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json.lang).toBe("es-MX");
    expect((await h.call("GET", "/api/me", undefined, { as: "casey@example.com" })).json.lang).toBeNull();
    await h.call("PUT", "/api/me/prefs", { lang: "en" }, { as: "blair@example.com" });
    expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json.lang).toBe("en");
  });

  it("rejects languages the app doesn't have", async () => {
    expect((await h.call("PUT", "/api/me/prefs", { lang: "fr" }, { as: "blair@example.com" })).status).toBe(400);
    expect((await h.call("PUT", "/api/me/prefs", { lang: "es-MX", theme: "dark" }, { as: "blair@example.com" })).status).toBe(400);
  });

  it("can be set when inviting a relative, who can change it after signing in", async () => {
    const added = await h.call("POST", "/api/family", { email: "abuela@example.com", name: "Abuela", lang: "es-MX" }, { as: "blair@example.com" });
    expect(added.status).toBe(200);
    expect((await h.call("POST", `/api/family/${added.json.id}/approve`, undefined, { as: "casey@example.com" })).status).toBe(200);
    expect((await h.joinAs("abuela@example.com")).status).toBe(200); // signs in and accepts the invitation emailed on approval
    expect((await h.call("GET", "/api/me", undefined, { as: "abuela@example.com" })).json.lang).toBe("es-MX");
    expect((await h.call("PUT", "/api/me/prefs", { lang: "en" }, { as: "abuela@example.com" })).status).toBe(200);
    expect((await h.call("GET", "/api/me", undefined, { as: "abuela@example.com" })).json.lang).toBe("en");
    // Family members still can't reach the rest of the people layer.
    expect((await h.call("GET", "/api/state", undefined, { as: "abuela@example.com" })).status).toBe(403);
  });
});

describe("the private plan in Spanish", () => {
  it("serves the translated copy to travelers, English when there's none, and never to family", async () => {
    const es = await h.call("GET", "/api/plan/private?lang=es-MX", undefined, { as: "blair@example.com" });
    expect(es.status).toBe(200);
    expect(es.json.translated).toBe("es-MX");
    const en = await h.call("GET", "/api/plan/private", undefined, { as: "blair@example.com" });
    expect(en.json.translated).toBeUndefined();
    const unknown = await h.call("GET", "/api/plan/private?lang=fr", undefined, { as: "blair@example.com" });
    expect(unknown.json.translated).toBeUndefined();
    expect((await h.call("GET", "/api/plan/private?lang=es-MX", undefined, { as: "mum@example.com" })).status).toBe(403);
    expect((await h.call("GET", "/content/es-MX/private.json", undefined, { as: "alex@example.com" })).status).toBe(404);
  });
});

describe("the way back to every trip (roadmap U.3)", () => {
  it("/api/me gives the portal's address from PORTAL_HOST, to travelers and followers, and nothing when it is not set", async () => {
    const before = h.env.PORTAL_HOST;
    try {
      h.env.PORTAL_HOST = "portal.example.test";
      expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com", scheme: "https" })).json.portal_url).toBe("https://portal.example.test/");
      expect((await h.call("GET", "/api/me", undefined, { as: "mum@example.com", scheme: "https" })).json.portal_url).toBe("https://portal.example.test/");
      h.env.PORTAL_HOST = undefined;
      expect((await h.call("GET", "/api/me", undefined, { as: "blair@example.com" })).json).not.toHaveProperty("portal_url");
    } finally {
      h.env.PORTAL_HOST = before;
    }
  });
});
