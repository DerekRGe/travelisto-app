/**
 * The routine's icon tool (roadmap 5.13) with the image service and the trip both faked: the request it builds, how it reads an answer
 * and a refusal, and the whole command (generate, size, store). The real service is never called here: it costs money.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { pngDimensions } from "../src/shared/trip-icon";
import { agent } from "./agent";
import { chooseProvider, DEFAULT_IMAGE_MODEL, DEFAULT_OPENAI_IMAGE_MODEL, GEMINI_URL, generateImage, geminiRequest, ImageServiceError, imageFromResponse, OPENAI_URL, openaiRequest } from "./icon";
import { UsageError } from "./plan";

const KEY = "test-key-never-shown-0123456789";
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A made-up picture as the service would send it: a JPEG, not square. */
const jpeg = () => sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 20, g: 120, b: 140 } } }).jpeg().toBuffer();
const answer = (data: string) => ({ id: "x", steps: [{ type: "model_output", content: [{ type: "text", text: "Here it is." }, { type: "image", mime_type: "image/jpeg", data }] }] });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the request", () => {
  it("asks for one square JPEG from the model, with the key in a header and never in the address", () => {
    const { url, init } = geminiRequest("A flat lighthouse", "some-model", KEY);
    expect(url).toBe(GEMINI_URL);
    expect(url).not.toContain(KEY);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "x-goog-api-key": KEY, "Content-Type": "application/json", "Api-Revision": "2026-05-20" });
    expect(JSON.parse(String(init.body))).toEqual({ model: "some-model", input: [{ type: "text", text: "A flat lighthouse" }], response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1" } });
  });
});

describe("the OpenAI request", () => {
  it("asks for one square image with the key in a bearer header and never in the address", () => {
    const { url, init } = openaiRequest("A flat lighthouse", "some-model", KEY);
    expect(url).toBe(OPENAI_URL);
    expect(url).not.toContain(KEY);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ model: "some-model", prompt: "A flat lighthouse", n: 1, size: "1024x1024", quality: "medium" });
  });
  it("reads data[0].b64_json, and says so when there is none", async () => {
    const b = Buffer.from([5, 6, 7]).toString("base64");
    const { bytes, model } = await generateImage("p", { OPENAI_API_KEY: KEY }, async () => json(200, { data: [{ b64_json: b }] }));
    expect([...bytes]).toEqual([5, 6, 7]);
    expect(model).toBe(`openai/${DEFAULT_OPENAI_IMAGE_MODEL}`);
    await expect(generateImage("p", { OPENAI_API_KEY: KEY }, async () => json(200, { data: [] }))).rejects.toThrow(ImageServiceError);
  });
});

describe("choosing the provider", () => {
  it("uses the one IMAGE_PROVIDER names, with its own key and model", () => {
    expect(chooseProvider({ IMAGE_PROVIDER: "openai", OPENAI_API_KEY: KEY, GEMINI_API_KEY: "g", OPENAI_IMAGE_MODEL: "m" })).toEqual({ provider: "openai", key: KEY, model: "m" });
    expect(chooseProvider({ IMAGE_PROVIDER: "gemini", OPENAI_API_KEY: "o", GEMINI_API_KEY: KEY })).toEqual({ provider: "gemini", key: KEY, model: DEFAULT_IMAGE_MODEL });
  });
  it("unset, uses whichever key is present, Gemini first", () => {
    expect(chooseProvider({ OPENAI_API_KEY: "o", GEMINI_API_KEY: "g" }).provider).toBe("gemini");
    expect(chooseProvider({ OPENAI_API_KEY: "o" })).toMatchObject({ provider: "openai", model: DEFAULT_OPENAI_IMAGE_MODEL });
  });
  it("skips (usage error) with no key, with the named provider's key missing, or with an unknown provider", () => {
    expect(() => chooseProvider({})).toThrow(UsageError);
    expect(() => chooseProvider({ IMAGE_PROVIDER: "openai", GEMINI_API_KEY: "g" })).toThrow(/OPENAI_API_KEY is not set/);
    expect(() => chooseProvider({ IMAGE_PROVIDER: "gemini", OPENAI_API_KEY: "o" })).toThrow(/GEMINI_API_KEY is not set/);
    expect(() => chooseProvider({ IMAGE_PROVIDER: "other", GEMINI_API_KEY: "g" })).toThrow(UsageError);
  });
});

describe("reading the answer", () => {
  it("takes the first image block, wherever it sits, or an inline_data part", () => {
    const b = Buffer.from([1, 2, 3, 4]).toString("base64");
    expect([...imageFromResponse(answer(b))]).toEqual([1, 2, 3, 4]);
    expect([...imageFromResponse({ outputs: [{ content: { parts: [{ inline_data: { mime_type: "image/jpeg", data: b } }] } }] })]).toEqual([1, 2, 3, 4]);
    expect([...imageFromResponse({ candidates: [{ content: { parts: [{ inlineData: { data: b } }] } }] })]).toEqual([1, 2, 3, 4]);
  });
  it("with no image, says what the service said instead", () => {
    expect(() => imageFromResponse({ steps: [{ content: [{ type: "text", text: "I can't draw that." }] }] })).toThrow(/no image: I can't draw that\./);
    expect(() => imageFromResponse({})).toThrow(ImageServiceError);
  });
  it("names a used-up account (402), a refused key, and passes the service's own words for the rest, never the key", async () => {
    const env = { GEMINI_API_KEY: KEY };
    const fail = (status: number, body: unknown) => generateImage("p", env, async () => json(status, body));
    await expect(fail(402, { error: { message: "Prepaid credits exhausted", code: "payment_required" } })).rejects.toThrow(/prepaid credits are used up/);
    await expect(fail(403, { error: { message: "bad key" } })).rejects.toThrow(/refused the key/);
    const e = (await fail(400, { error: { message: "mime_type must be image/jpeg", code: "invalid_request" } }).catch((x: Error) => x)) as Error;
    expect(e.message).toBe("The image service refused the request (400 invalid_request): mime_type must be image/jpeg");
    expect(e.message).not.toContain(KEY);
  });
  it("with no key, makes no request and says so", async () => {
    let called = false;
    await expect(generateImage("p", {}, async () => ((called = true), json(200, {})))).rejects.toThrow(UsageError);
    expect(called).toBe(false);
  });
});

describe("npm run agent -- icon <prompt file>", () => {
  it("generates, sizes and stores one candidate with its model and prompt, and prints its id", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "icon-test-"));
    dirs.push(dir);
    const promptFile = path.join(dir, "prompt.txt");
    writeFileSync(promptFile, "A bold flat lighthouse on a teal ground\n");
    const image = (await jpeg()).toString("base64");
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url === GEMINI_URL ? json(200, answer(image)) : json(201, { id: "0123456789ab" });
    }) as unknown as typeof fetch;
    const lines: string[] = [];
    const code = await agent(["icon", promptFile, "--out", path.join(dir, "out")], { base: "https://trip.example.test", env: { GEMINI_API_KEY: KEY, TRIP_RUN_TOKEN: "trun_x" }, fetch: fake }, { out: (l) => lines.push(l) });
    expect(code).toBe(0);
    expect(lines).toEqual(["0123456789ab"]);
    expect(calls.map((c) => c.url)).toEqual([GEMINI_URL, "https://trip.example.test/api/triage/icons"]);
    expect(JSON.parse(String(calls[0].init.body)).model).toBe(DEFAULT_IMAGE_MODEL);
    expect(JSON.parse(String(calls[1].init.body)).model).toBe(`gemini/${DEFAULT_IMAGE_MODEL}`);
    const up = calls[1];
    expect((up.init.headers as Record<string, string>).authorization).toBe("Bearer trun_x");
    const body = JSON.parse(String(up.init.body)) as { images: Record<string, string>; model: string; prompt: string };
    expect(body.model).toBe(`gemini/${DEFAULT_IMAGE_MODEL}`);
    expect(body.prompt).toBe("A bold flat lighthouse on a teal ground");
    for (const size of [512, 192, 180]) expect(pngDimensions(Buffer.from(body.images[size], "base64")), String(size)).toEqual({ width: size, height: size });
    // The key reaches the image service's header and nothing else.
    expect(String(up.init.body)).not.toContain(KEY);
    expect(JSON.stringify(up.init.headers)).not.toContain(KEY);
    expect(lines.join("\n")).not.toContain(KEY);
  });
  it("uses GEMINI_IMAGE_MODEL when it is set, and needs a prompt file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "icon-test-"));
    dirs.push(dir);
    const promptFile = path.join(dir, "prompt.txt");
    writeFileSync(promptFile, "x");
    const image = (await jpeg()).toString("base64");
    const sent: string[] = [];
    const fake = (async (url: string, init: RequestInit) => (url === GEMINI_URL ? (sent.push(JSON.parse(String(init.body)).model), json(200, answer(image))) : json(201, { id: "0123456789ab" }))) as unknown as typeof fetch;
    await agent(["icon", promptFile], { base: "https://t.test", env: { GEMINI_API_KEY: KEY, GEMINI_IMAGE_MODEL: "another-model", TRIAGE_TOKEN: "t" }, fetch: fake }, { out: () => {} });
    expect(sent).toEqual(["another-model"]);
    await expect(agent(["icon"], { base: "https://t.test", env: { GEMINI_API_KEY: KEY }, fetch: fake }, { out: () => {} })).rejects.toThrow(UsageError);
  });
});
