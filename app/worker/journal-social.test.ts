/** The journal as a conversation: family reactions and replies, shared photo entries, translations and "last seen". */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { onPostPublished } from "./journal";
import { JOURNAL_SOCIAL_PER_MINUTE, retryJournalTranslations } from "./journal-social";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const FAMILY = "mum@example.com";
const BLAIR = "blair@example.com";
const CASEY = "casey@example.com";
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

const write = (id: string, extra: Record<string, unknown> = {}, as = BLAIR) => h.call("POST", "/api/journal", { id, trip_date: "2026-11-10", body: "We had the best duck tonight", ...extra }, { as });
const photo = (postId: string, id: string, as = BLAIR, caption?: string) =>
  h.call("PUT", `/api/journal/${postId}/photos/${id}`, undefined, {
    as,
    headers: { "content-type": "image/jpeg", ...(caption ? { "x-journal-caption": encodeURIComponent(caption) } : {}) },
    raw: new Uint8Array([1, 2, 3]),
  });
const feed = async (as = BLAIR) => (await h.call("GET", "/api/journal", undefined, { as })).json;
const react = (postId: string, key: string, as = FAMILY, on = true) => h.call(on ? "PUT" : "DELETE", `/api/journal/${postId}/reactions/${key}`, undefined, { as });
const reply = (postId: string, id: string, body = "So happy for you!", as = FAMILY, headers: Record<string, string> = {}) => h.call("POST", `/api/journal/${postId}/replies`, { id, body }, { as, headers });

describe("family reactions and replies", () => {
  it("family can react (one of each, toggled) and reply on a post they can see; travelers see it with the family name", async () => {
    await write("post-0001");
    expect((await react("post-0001", "heart")).status).toBe(200);
    expect((await react("post-0001", "heart")).status).toBe(200); // a second tap of "on" is still one
    expect((await react("post-0001", "clap")).status).toBe(200);
    expect((await reply("post-0001", "reply-0001")).status).toBe(201);
    const seen = (await feed()).posts[0];
    expect(seen.reactions).toEqual([
      { key: "heart", by: ["Mum"], mine: false },
      { key: "clap", by: ["Mum"], mine: false },
    ]);
    expect(seen.replies).toMatchObject([{ id: "reply-0001", author: "Mum", family: true, body: "So happy for you!", mine: false, removable: true }]);
    expect(JSON.stringify(seen)).not.toContain(FAMILY);
    expect((await react("post-0001", "heart", FAMILY, false)).status).toBe(200);
    expect((await feed(FAMILY)).posts[0].reactions).toEqual([{ key: "clap", by: ["Mum"], mine: true }]);
  });

  it("a travelers-only post answers 404 to family, never 403, and nothing is written", async () => {
    await write("post-0002", { travelers_only: true });
    for (const res of [await react("post-0002", "heart"), await reply("post-0002", "reply-0002"), await h.call("DELETE", "/api/journal/post-0002/replies/reply-x", undefined, { as: FAMILY })]) {
      expect(res.status).toBe(404);
    }
    // Same answer as a post that doesn't exist.
    expect((await react("post-nope-1", "heart")).status).toBe(404);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM journal_reactions").first<{ n: number }>())?.n).toBe(0);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM journal_replies").first<{ n: number }>())?.n).toBe(0);
  });

  it("family still can't post, add photos, delete posts or reach anything else", async () => {
    await write("post-0003");
    expect((await h.call("POST", "/api/journal", { id: "post-0004", trip_date: "2026-11-10", body: "x" }, { as: FAMILY })).status).toBe(403);
    expect((await photo("post-0003", "photo-0003", FAMILY)).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0003/photos/photo-0003", undefined, { as: FAMILY })).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0003", undefined, { as: FAMILY })).status).toBe(403);
    expect((await h.call("POST", "/api/journal/post-0003/to-comment", undefined, { as: FAMILY })).status).toBe(403);
    expect((await h.call("POST", "/api/comments", { target_id: "h-1", body: "hi" }, { as: FAMILY })).status).toBe(403);
  });

  it("refuses an unknown reaction and an over-long reply", async () => {
    await write("post-0005");
    expect((await react("post-0005", "angry")).status).toBe(400);
    expect((await reply("post-0005", "reply-0005", "x".repeat(501))).status).toBe(400);
    expect((await reply("post-0005", "reply-0006", "   ")).status).toBe(400);
  });

  it("family delete only their own reply; travelers can remove any", async () => {
    await write("post-0007");
    await reply("post-0007", "reply-0071", "From Mum");
    await reply("post-0007", "reply-0072", "From Blair", BLAIR);
    expect((await h.call("DELETE", "/api/journal/post-0007/replies/reply-0072", undefined, { as: FAMILY })).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0007/replies/reply-0071", undefined, { as: FAMILY })).status).toBe(200);
    await reply("post-0007", "reply-0073", "Again from Mum");
    expect((await h.call("DELETE", "/api/journal/post-0007/replies/reply-0073", undefined, { as: CASEY })).status).toBe(200);
    expect((await feed()).posts[0].replies.map((r: { id: string }) => r.id)).toEqual(["reply-0072"]);
    expect((await feed(FAMILY)).posts[0].replies[0]).toMatchObject({ id: "reply-0072", removable: false, family: false });
  });

  it("a resent reply lands once (by id and by idempotency key); someone else's id is refused", async () => {
    await write("post-0008");
    const key = { "x-idempotency-key": "w-reply-0008" };
    expect((await reply("post-0008", "reply-0008", "Hi", FAMILY, key)).status).toBe(201);
    const again = await reply("post-0008", "reply-0008", "Hi", FAMILY, key);
    expect(again.status).toBe(201);
    expect(again.headers.get("x-idempotent-replay")).toBe("1");
    expect((await reply("post-0008", "reply-0008", "Hi")).status).toBe(201);
    expect((await reply("post-0008", "reply-0008", "Mine now", BLAIR)).status).toBe(409);
    expect((await feed()).posts[0].replies).toHaveLength(1);
  });

  it("rate-limits reactions and replies per person", async () => {
    await write("post-0009");
    for (let i = 0; i < JOURNAL_SOCIAL_PER_MINUTE; i++) expect((await react("post-0009", i % 2 ? "heart" : "wow", FAMILY, i % 4 < 2)).status).toBe(200);
    const res = await reply("post-0009", "reply-0009");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    // Someone else isn't held up.
    expect((await react("post-0009", "heart", CASEY)).status).toBe(200);
  });

  it("deleting a post takes its reactions, replies and translations with it", async () => {
    await write("post-0010");
    await react("post-0010", "heart");
    await reply("post-0010", "reply-0010");
    expect((await h.call("DELETE", "/api/journal/post-0010", undefined, { as: BLAIR })).status).toBe(200);
    for (const t of ["journal_reactions", "journal_replies", "journal_translations"]) expect((await h.tripDb.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>())?.n).toBe(0);
  });

  it("a post family answered can't be moved to comments", async () => {
    await write("post-0011", { items: [{ id: "h-1", kind: "hotel", name: "Hotel" }] });
    await reply("post-0011", "reply-0011");
    expect((await h.call("POST", "/api/journal/post-0011/to-comment", undefined, { as: BLAIR })).status).toBe(409);
  });
});

describe("photo-only posts and shared entries", () => {
  it("a post can be photos only: hidden until its first photo is in", async () => {
    expect((await write("post-0101", { body: "" })).status).toBe(201);
    expect((await feed()).posts).toEqual([]);
    expect((await feed(FAMILY)).posts).toEqual([]);
    expect((await photo("post-0101", "photo-0101")).status).toBe(201);
    expect((await photo("post-0101", "photo-0102")).status).toBe(201);
    const [p] = (await feed(FAMILY)).posts;
    expect(p).toMatchObject({ body: "", photos: ["photo-0101", "photo-0102"] });
    expect(typeof onPostPublished).toBe("function"); // the hook wave 3 fills in
  });

  it("any traveler adds photos to another's post, credited to them; only they or the author remove one", async () => {
    await write("post-0102");
    expect((await photo("post-0102", "photo-0201")).status).toBe(201);
    expect((await photo("post-0102", "photo-0202", CASEY, "Casey's view")).status).toBe(201);
    const blair = (await feed(BLAIR)).posts[0];
    expect(blair.photo_by).toEqual({ "photo-0202": "Casey" });
    expect(blair.removable).toEqual(["photo-0201", "photo-0202"]);
    expect((await feed(CASEY)).posts[0].removable).toEqual(["photo-0202"]);
    expect((await feed(FAMILY)).posts[0].removable).toBeUndefined();
    expect((await h.call("DELETE", "/api/journal/post-0102/photos/photo-0201", undefined, { as: CASEY })).status).toBe(403);
    expect((await h.call("DELETE", "/api/journal/post-0102/photos/photo-0202", undefined, { as: CASEY })).status).toBe(200);
    expect((await h.call("DELETE", "/api/journal/post-0102/photos/photo-0201", undefined, { as: BLAIR })).status).toBe(200);
    expect((await feed()).posts[0].photos).toEqual([]);
  });

  it("a photo id another traveler is uploading can't be taken over", async () => {
    await write("post-0103");
    expect((await photo("post-0103", "photo-0301")).status).toBe(201);
    const res = await photo("post-0103", "photo-0301", CASEY);
    expect(res.status).toBe(409);
  });

  it("each person has their own share of a shared post", async () => {
    await write("post-0104");
    for (let i = 0; i < 10; i++) expect((await photo("post-0104", `photo-e${i}xxxxxx`)).status).toBe(201);
    expect((await photo("post-0104", "photo-e10xxxxx")).status).toBe(409);
    expect((await photo("post-0104", "photo-j0xxxxxx", CASEY)).status).toBe(201);
  }, 20_000); // 12 real uploads through the worker
});

describe("translations", () => {
  it("translates a post into the other language once, when posted, and serves it to every reader", async () => {
    await write("post-0201", { lang: "en" });
    expect(run).toHaveBeenCalledTimes(1);
    const p = (await feed(FAMILY)).posts[0];
    expect(p.lang).toBe("en");
    expect(p.translated).toEqual({ "es-MX": { body: "ES: We had the best duck tonight" } });
    await feed(FAMILY);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("short words it can't place use the writer's language as the guess", async () => {
    await write("post-0202", { body: "¡Wow!", lang: "es-MX" });
    expect((await feed()).posts[0].lang).toBe("es-MX");
    await write("post-0203", { body: "Stone wall 石墙", lang: "es-MX" });
    const p = (await feed()).posts.find((x: { id: string }) => x.id === "post-0203");
    expect(p.lang).toBe("es-MX");
    expect(Object.keys(p.translated)).toEqual(["en"]);
  });

  it("translates captions and replies too", async () => {
    await write("post-0204", { lang: "en" });
    await photo("post-0204", "photo-0204", BLAIR, "The duck being carved");
    await reply("post-0204", "reply-0204", "¡Qué rico se ve ese pato!");
    const p = (await feed()).posts[0];
    expect(p.translated["es-MX"].captions).toEqual({ "photo-0204": "ES: The duck being carved" });
    expect(p.replies[0]).toMatchObject({ lang: null, translated: { en: "ES: ¡Qué rico se ve ese pato!" } });
  });

  it("fails soft: the post is saved and shows untranslated, then a bounded number of retries", async () => {
    run.mockRejectedValue(new Error("AI down"));
    expect((await write("post-0205")).status).toBe(201);
    const p = (await feed(FAMILY)).posts[0];
    expect(p.body).toBe("We had the best duck tonight");
    expect(p.translated).toBeUndefined();
    for (let i = 0; i < 5; i++) await h.inTrip(() => retryJournalTranslations(h.env));
    const row = await h.tripDb.prepare("SELECT status,attempts FROM journal_translations WHERE source_id='post-0205'").first<{ status: string; attempts: number }>();
    expect(row).toEqual({ status: "failed", attempts: 3 });
    const calls = run.mock.calls.length;
    await h.inTrip(() => retryJournalTranslations(h.env));
    expect(run.mock.calls.length).toBe(calls);
  });

  it("a retry after an outage fills it in", async () => {
    run.mockRejectedValueOnce(new Error("AI down")).mockRejectedValueOnce(new Error("AI down"));
    await write("post-0206");
    await h.inTrip(() => retryJournalTranslations(h.env));
    expect((await feed(FAMILY)).posts[0].translated).toEqual({ "es-MX": { body: "ES: We had the best duck tonight" } });
  });

  it("without Workers AI it waits without using up tries, and the cron backfills older posts", async () => {
    Object.assign(h.env, { AI: undefined });
    await write("post-0207");
    expect(await h.tripDb.prepare("SELECT status,attempts FROM journal_translations").first()).toEqual({ status: "pending", attempts: 0 });
    await h.tripDb.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES ('post-old1','Blair',?,'2026-11-09','Old words here and there',0,?)").bind(h.id("Blair"), new Date().toISOString()).run();
    Object.assign(h.env, { AI: { run } });
    await h.inTrip(() => retryJournalTranslations(h.env, { backfill: true }));
    const posts = (await feed()).posts;
    expect(posts.every((p: { translated?: unknown }) => p.translated)).toBe(true);
  });

  it("reuses a tap-to-translate result already in the cache", async () => {
    const { sha256 } = await import("./translate");
    await h.tripDb.prepare("INSERT INTO translations (source_hash,target_lang,text,created_at) VALUES (?,?,?,?)").bind(await sha256("We had the best duck tonight"), "es-MX", "Cenamos el mejor pato", new Date().toISOString()).run();
    await write("post-0208");
    expect(run).not.toHaveBeenCalled();
    expect((await feed()).posts[0].translated["es-MX"].body).toBe("Cenamos el mejor pato");
  });
});

describe("last seen and what's new", () => {
  it("keeps one marker per person across devices, only ever forward and never past now", async () => {
    const put = (body: unknown, as = FAMILY) => h.call("PUT", "/api/journal/seen", body, { as });
    expect((await put({ feed: "2026-11-13T00:00:00.000Z" })).json).toEqual({ feed: "2026-11-13T00:00:00.000Z", activity: null });
    expect((await put({ feed: "2026-11-12T00:00:00.000Z", activity: "2026-11-12T00:00:00Z" })).json).toEqual({ feed: "2026-11-13T00:00:00.000Z", activity: "2026-11-12T00:00:00Z" });
    const future = (await put({ feed: "2999-01-01T00:00:00Z" })).json.feed;
    expect(future < "2999").toBe(true);
    expect((await feed(FAMILY)).seen.feed).toBe(future);
    expect((await put({ feed: "yesterday" })).status).toBe(400);
  });

  it("counts new posts, reactions and replies since then, never the person's own or ones they can't see", async () => {
    await h.call("PUT", "/api/journal/seen", { feed: "2026-01-01T00:00:00Z", activity: "2026-01-01T00:00:00Z" }, { as: BLAIR });
    await h.call("PUT", "/api/journal/seen", { feed: "2026-01-01T00:00:00Z", activity: "2026-01-01T00:00:00Z" }, { as: FAMILY });
    await write("post-0301");
    await write("post-0302", { travelers_only: true }, CASEY);
    await write("post-0303", {}, CASEY);
    await react("post-0301", "heart");
    await react("post-0301", "heart", BLAIR);
    await reply("post-0301", "reply-0301");
    await reply("post-0302", "reply-0302", "travelers talk", BLAIR);
    const blair = (await h.call("GET", "/api/journal/activity", undefined, { as: BLAIR })).json;
    expect(blair).toMatchObject({ new_posts: 2, reactions: 1, replies: 1 });
    const mum = (await h.call("GET", "/api/journal/activity", undefined, { as: FAMILY })).json;
    expect(mum).toMatchObject({ new_posts: 2, reactions: 1, replies: 0 });
    const fresh = (await h.call("GET", "/api/journal/activity", undefined, { as: CASEY })).json;
    expect(fresh).toMatchObject({ new_posts: 0, reactions: 0, replies: 0, seen: { feed: null, activity: null } });
  });
});
