/** A trip's resources (roadmap 5.6, worker/resources.ts): links and files, who may add, read and remove them, and the routine's reads. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // owner
const BLAIR = { as: "blair@example.com" }; // traveler
const MUM = { as: "mum@example.com" }; // follower
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM resources").run();
});

const addLink = (body: unknown, who = BLAIR) => h.call("POST", "/api/trip/resources", body, who);
const addFile = (bytes: Uint8Array | string, type: string, filename: string | null, who = BLAIR, note?: string) =>
  h.call("POST", `/api/trip/resources?${filename === null ? "" : `filename=${encodeURIComponent(filename)}`}${note ? `&note=${encodeURIComponent(note)}` : ""}`, undefined, { ...who, raw: bytes, headers: { "content-type": type } });

describe("/api/trip/resources", () => {
  it("a traveler adds a link and a file; owners and travelers list them newest first, with who added each by account id", async () => {
    const link = await addLink({ url: "https://video.example.test/playlist?list=abc", note: "The creator's two playlists" });
    expect(link.status, link.text).toBe(201);
    expect(link.json).toMatchObject({ kind: "link", url: "https://video.example.test/playlist?list=abc", note: "The creator's two playlists", title: null, contentType: null, size: null, addedBy: h.id("Blair") });
    const file = await addFile("a,b\n1,2\n", "text/csv", "budget sketch.csv", ALEX, "Rough numbers");
    expect(file.status, file.text).toBe(201);
    expect(file.json).toMatchObject({ kind: "file", url: null, title: "budget sketch.csv", note: "Rough numbers", contentType: "text/csv", size: 8, addedBy: h.id("Alex") });

    const list = await h.call("GET", "/api/trip/resources", undefined, ALEX);
    expect(list.json.resources.map((r: { kind: string }) => r.kind)).toEqual(["file", "link"]);
    // The stored row holds the account id and a logical key in the trip's slice of the bucket, never a person's name or address. The
    // key names the attempt too (`-v-…`), so two attempts at one upload never share an object (docs/development/architecture.md §6, "Operations").
    const row = await h.tripDb.prepare("SELECT added_by_id, file_key FROM resources WHERE kind='file'").first<{ added_by_id: string; file_key: string }>();
    expect(row).toEqual({ added_by_id: h.id("Alex"), file_key: expect.stringMatching(/^resources\/rs-[a-z0-9]+-v-[a-z0-9]+-budget sketch\.csv$/) });
    expect(await (await h.files.get(`trips/fixture/${row!.file_key}`))!.text()).toBe("a,b\n1,2\n");

    // The file comes back as a download that a browser never runs.
    const got = await h.call("GET", `/api/trip/resources/${file.json.id}/file`, undefined, BLAIR);
    expect(got.status).toBe(200);
    expect(got.text).toBe("a,b\n1,2\n");
    expect(got.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(got.headers.get("content-security-policy")).toBe("sandbox");
    // Adding marks the trip for the routine.
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first()).not.toBeNull();
  });

  it("refuses a link that is not http or https, a file of another type, an empty or nameless file, and one over 15 MB", async () => {
    expect((await addLink({ url: "javascript:alert(1)" })).status).toBe(400);
    expect((await addLink({ url: "ftp://files.example.test/x" })).status).toBe(400);
    expect((await addLink({ url: "https://a.example.test", extra: 1 })).status).toBe(400);
    expect((await addFile("<html>", "text/html", "page.html")).json).toMatchObject({ code: "type" });
    expect((await addFile("", XLSX, "empty.xlsx")).json).toMatchObject({ code: "empty" });
    expect((await addFile("x", XLSX, null)).json).toMatchObject({ code: "filename" });
    const big = await addFile(new Uint8Array(15 * 1024 * 1024 + 1), "application/pdf", "big.pdf");
    expect(big.status).toBe(413);
    expect((await h.tripDb.prepare("SELECT COUNT(*) AS n FROM resources").first<{ n: number }>())!.n).toBe(0);
  });

  it("only an owner removes one, softly: it is no longer listed or served, and the row stays", async () => {
    const link = (await addLink({ url: "https://blog.example.test/a" })).json;
    const file = (await addFile("x", "text/plain", "notes.txt")).json;
    expect((await h.call("DELETE", `/api/trip/resources/${link.id}`, undefined, BLAIR)).status).toBe(403);
    expect((await h.call("DELETE", `/api/trip/resources/${link.id}`, undefined, ALEX)).status).toBe(200);
    expect((await h.call("DELETE", `/api/trip/resources/${file.id}`, undefined, ALEX)).status).toBe(200);
    expect((await h.call("DELETE", `/api/trip/resources/${file.id}`, undefined, ALEX)).status).toBe(404);
    expect((await h.call("GET", "/api/trip/resources", undefined, BLAIR)).json.resources).toEqual([]);
    expect((await h.call("GET", `/api/trip/resources/${file.id}/file`, undefined, BLAIR)).status).toBe(404);
    const rows = await h.tripDb.prepare("SELECT removed_at FROM resources").all<{ removed_at: string | null }>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results.every((r) => r.removed_at !== null)).toBe(true);
  });

  it("a follower can neither read nor add them", async () => {
    await addLink({ url: "https://blog.example.test/a" });
    expect((await h.call("GET", "/api/trip/resources", undefined, MUM)).status).toBe(403);
    expect((await addLink({ url: "https://blog.example.test/b" }, MUM)).status).toBe(403);
  });
});

describe("/api/triage/resources", () => {
  it("the routine lists them and fetches a file's bytes with the triage token; without it, nothing", async () => {
    await addLink({ url: "https://video.example.test/playlist?list=abc" });
    const file = (await addFile("col\n1\n", "text/csv", "sheet.csv")).json;
    const list = await h.call("GET", "/api/triage/resources", undefined, { triage: true });
    expect(list.status).toBe(200);
    expect(list.json.resources).toHaveLength(2);
    // Found by id: two added in the same millisecond come in either order.
    expect(list.json.resources.find((r: { id: string }) => r.id === file.id)).toMatchObject({ id: file.id, kind: "file", title: "sheet.csv", contentType: "text/csv", size: 6 });
    const bytes = await h.call("GET", `/api/triage/resources/${file.id}/file`, undefined, { triage: true });
    expect(bytes.status).toBe(200);
    expect(bytes.text).toBe("col\n1\n");
    expect((await h.call("GET", "/api/triage/resources/rs-nothing/file", undefined, { triage: true })).status).toBe(404);
    expect((await h.call("GET", "/api/triage/resources")).status).toBe(401);
    expect((await h.call("GET", "/api/triage/resources", undefined, BLAIR)).status).toBe(401);
  });
});
