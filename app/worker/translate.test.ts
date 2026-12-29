/** Tap to translate (docs/spanish-plan.md, phase 4): people's own words, by id, cached per language. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const run = vi.fn();

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM translations").run();
  run.mockReset();
  run.mockImplementation(async (model: string, input: { messages?: { content: string }[]; text?: string }) =>
    model.includes("llama") ? { response: `ES: ${input.messages?.at(-1)?.content}` } : { translated_text: `fallback: ${input.text}` },
  );
  Object.assign(h.env, { AI: { run } });
});

async function comment(body: string, as = "casey@example.com") {
  const r = await h.call("POST", "/api/comments", { target_id: "h-1", body }, { as });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe("POST /api/translate", () => {
  it("translates a comment once, then serves it from D1", async () => {
    const id = await comment("Let's take the gondola up 慕田峪");
    const first = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" }, { as: "blair@example.com" });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ text: "ES: Let's take the gondola up 慕田峪", cached: false });
    const again = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" }, { as: "alex@example.com" });
    expect(again.json).toEqual({ text: "ES: Let's take the gondola up 慕田峪", cached: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("translates an idea's title, details or question by field", async () => {
    const item = await h.call("POST", "/api/backlog", { type: "idea", title: "Mercado nocturno", body: "Cerca del hotel" }, { as: "blair@example.com" });
    const title = await h.call("POST", "/api/translate", { kind: "backlog", id: item.json.id, field: "title", to: "en" }, { as: "alex@example.com" });
    expect(title.json.text).toBe("ES: Mercado nocturno");
    const body = await h.call("POST", "/api/translate", { kind: "backlog", id: item.json.id, to: "en" }, { as: "alex@example.com" });
    expect(body.json.text).toBe("ES: Cerca del hotel");
    expect((await h.call("POST", "/api/translate", { kind: "backlog", id: item.json.id, field: "resolution_note", to: "en" })).status).toBe(404);
  });

  it("keeps facts from the message and writes month dates for the reader", async () => {
    const id = await comment("Leave at 3pm on Nov 9, CX367");
    run.mockImplementation(async (_: string, input: { messages?: { content: string }[] }) => {
      expect(input.messages?.at(-1)?.content).toBe("Leave at {{F0}} on {{F1}}, {{F2}}");
      return { response: "Sal {{F1}} a las {{F0}} en {{F2}}" };
    });
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.json.text).toBe("Sal 9 nov a las 3pm en CX367");
  });

  it("doesn't fail on facts the translation adds (Spanish to English)", async () => {
    const id = await comment("Llegamos el 9 nov por la tarde");
    run.mockImplementation(async () => ({ response: "We arrive {{F0}} in the afternoon, around 3 pm" }));
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "en" });
    expect(r.status).toBe(200);
    expect(r.json.text).toBe("We arrive Nov 9 in the afternoon, around 3 pm");
  });

  it("refuses with a specific error when both models lose a placeholder, and caches nothing", async () => {
    const id = await comment("Leave at 14:30 on CX367");
    run.mockImplementation(async (model: string) => (model.includes("llama") ? { response: "Sal a las 18:30 en {{F1}}" } : { translated_text: "Sal {{F0}}" }));
    const count = () => h.tripDb.prepare("SELECT count(*) AS n FROM translations").first<{ n: number }>();
    const before = await count();
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.status).toBe(422);
    expect(await count()).toEqual(before);
  });

  it("re-translates a cached row that lost a fact, and refuses if that fails too", async () => {
    const id = await comment("Leave at 14:30 on CX367");
    await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    await h.tripDb.prepare("UPDATE translations SET text='Sal a las 18:30 en CX367'").run();
    const again = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(again.json.cached).toBe(false);
    expect(again.json.text).toContain("14:30");
    await h.tripDb.prepare("UPDATE translations SET text='Sal a las 18:30 en CX367'").run();
    run.mockImplementation(async () => ({ response: "nada", translated_text: "nada" }));
    expect((await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" })).status).toBe(422);
  });

  it("serves an old cached row whose facts are all there, even with extras or localized dates", async () => {
    const id = await comment("Leave Nov 9 at 3pm");
    await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    await h.tripDb.prepare("UPDATE translations SET text='Sal el 9 de nov a las 3 p. m. o 16:00'").run();
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.json).toEqual({ text: "Sal el 9 de nov a las 3 p. m. o 16:00", cached: true });
  });

  it("protects Spanish navigation identifiers for live translation into English", async () => {
    const id = await comment("Línea 10 a salida 2, puerta A12, andén 4");
    run.mockImplementation(async (_: string, input: { messages?: { content: string }[] }) => {
      expect(input.messages?.at(-1)?.content).toBe("Línea {{F0}} a salida {{F1}}, puerta {{F2}}, andén {{F3}}");
      return { response: "Line {{F0}} to Exit {{F1}}, Gate {{F2}}, Platform {{F3}}" };
    });
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "en" });
    expect(r.json).toEqual({ text: "Line 10 to Exit 2, Gate A12, Platform 4", cached: false });
  });

  it.each([
    "Toma la Línea 11 hasta la salida 9.",
    "Toma la Línea 10.",
    "Toma la Línea 10 hasta la salida 2, puerta 9.",
    "Toma la salida 10 hasta la línea 2.",
  ])("re-translates old cached navigation identifiers: %s", async (cached) => {
    const id = await comment("Take Line 10 to Exit 2.");
    await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    await h.tripDb.prepare("UPDATE translations SET text=?").bind(cached).run();
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.json.cached).toBe(false);
    expect(r.json.text).toContain("Line 10 to Exit 2");
  });

  it("keeps a valid localized navigation cache row", async () => {
    const id = await comment("Take Line 10 to Exit 2.");
    await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    await h.tripDb.prepare("UPDATE translations SET text='Toma la Línea 10 hasta la salida 2.'").run();
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.json).toEqual({ text: "Toma la Línea 10 hasta la salida 2.", cached: true });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    "Salida {{F0}} hasta línea {{F1}}.",
    "Línea {{F0}}, salida {{F1}}, puerta 9.",
  ])("refuses live navigation mutations even when all placeholders survive: %s", async (reply) => {
    const id = await comment("Take Line 10 to Exit 2.");
    run.mockImplementation(async () => ({ response: reply, translated_text: reply }));
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.status).toBe(422);
    expect(await h.tripDb.prepare("SELECT count(*) AS n FROM translations").first()).toEqual({ n: 0 });
  });

  it("falls back to the translation model when the chat model fails", async () => {
    run.mockImplementationOnce(async () => {
      throw new Error("capacity");
    });
    const id = await comment("See you there");
    const r = await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" });
    expect(r.json.text).toBe("fallback: See you there");
    expect(run.mock.calls[1][0]).toContain("m2m100");
    expect(run.mock.calls[1][1]).toMatchObject({ source_lang: "en", target_lang: "es" });
  });

  it("only takes ids, never free text, and only from travelers", async () => {
    expect((await h.call("POST", "/api/translate", { text: "anything", to: "es-MX" })).status).toBe(400);
    expect((await h.call("POST", "/api/translate", { kind: "comment", id: "nope", to: "es-MX" })).status).toBe(404);
    expect((await h.call("POST", "/api/translate", { kind: "comment", id: "x", field: "created_by", to: "es-MX" })).status).toBe(400);
    const id = await comment("Hi");
    expect((await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" }, { as: "mum@example.com" })).status).toBe(403);
  });

  it("says so when Workers AI isn't available, and when it fails", async () => {
    const id = await comment("Hello");
    Object.assign(h.env, { AI: undefined });
    expect((await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" })).status).toBe(503);
    Object.assign(h.env, { AI: { run: async () => Promise.reject(new Error("down")) } });
    expect((await h.call("POST", "/api/translate", { kind: "comment", id, to: "es-MX" })).status).toBe(503);
  });
});
