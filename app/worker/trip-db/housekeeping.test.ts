/** The housekeeping RPCs task 1.7 builds on: schemaVersion, stats, export and import, destroy. */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getMeta, setMeta } from "../db";
import type { DumpChunk, ExportCursor, ExportPage } from "./dump";
import { tripAdmin, tripDb } from "./remote-d1";

async function exportAll(tripId: string, maxBytes?: number): Promise<{ chunks: DumpChunk[]; pages: number }> {
  const admin = tripAdmin(env, tripId);
  const chunks: DumpChunk[] = [];
  let cursor: ExportCursor | null = null;
  let pages = 0;
  do {
    const page: ExportPage = await admin.exportPage(cursor, maxBytes);
    pages++;
    if (page.chunk) chunks.push(page.chunk);
    cursor = page.next;
  } while (cursor);
  return { chunks, pages };
}

async function seed(tripId: string) {
  const d = tripDb(env, tripId);
  await setMeta(d, "k", "it's; a \"quote\"\nnewline");
  const ins = "INSERT INTO usage_events (at,user_id,role,kind,name,path) VALUES (?,?,?,?,?,?)";
  await d.batch(Array.from({ length: 450 }, (_, i) => d.prepare(ins).bind(`2027-02-08T01:${String(i % 60).padStart(2, "0")}:00Z`, `u${i % 7}`, "traveler", "view", "view", i % 5 === 0 ? null : `/p/${i}`)));
  await d.batch([
    d.prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,created_at) VALUES (?,?,?,?,?,?)").bind("p-1", "traveler-a", "a@example.invalid", "2027-02-09", "x".repeat(150_000), "t"), // above the 100 KB statement limit: must travel as a bound value
    d.prepare("INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at) VALUES (?,?,?,?,?,?)").bind("ph-1", "p-1", "k/1", "image/jpeg", 10, "t"),
  ]);
}

describe("schemaVersion and stats", () => {
  it("report what is applied, what is pending, row counts and the database size", async () => {
    await seed("hk-stats");
    const stub = tripAdmin(env, "hk-stats");
    const v = await stub.schemaVersion();
    expect(v.applied.length).toBeGreaterThanOrEqual(48);
    expect(v.pending).toEqual([]);
    const s = await stub.stats();
    expect(s.tables.usage_events).toBe(450);
    expect(s.tables.journal_posts).toBe(1);
    expect(s.rows).toBeGreaterThanOrEqual(453);
    expect(s.databaseSizeBytes).toBeGreaterThan(100_000);
    expect(Object.keys(s.tables)).not.toContain("_trip_migrations");
  });
});

describe("export and import", () => {
  it("round-trips every row into a fresh trip database, in chunks, including a 150 KB value and awkward text", async () => {
    await seed("hk-src");
    const src = await tripAdmin(env, "hk-src").stats();
    const { chunks, pages } = await exportAll("hk-src", 20_000);
    expect(pages).toBeGreaterThan(5); // small chunks: it really paged
    expect(JSON.parse(JSON.stringify(chunks))).toEqual(chunks); // plain JSON, so a CLI can write it to a file

    const dst = tripAdmin(env, "hk-dst");
    await dst.importData(chunks.slice(0, 1), { reset: true });
    await dst.importData(chunks.slice(1));
    const got = await dst.stats();
    expect(got.tables).toEqual(src.tables);
    expect(await getMeta(tripDb(env, "hk-dst"), "k")).toBe("it's; a \"quote\"\nnewline");
    const big = await tripDb(env, "hk-dst").prepare("SELECT length(body) AS n FROM journal_posts WHERE id='p-1'").first<{ n: number }>();
    expect(big?.n).toBe(150_000);
    // And back out again: the second export equals the first.
    expect((await exportAll("hk-dst", 20_000)).chunks).toEqual(chunks);
  });

  it("import with reset replaces what is there, and an import that fails changes nothing", async () => {
    const d = tripDb(env, "hk-replace");
    await setMeta(d, "old", "1");
    const stub = tripAdmin(env, "hk-replace");
    const bad: DumpChunk[] = [
      { table: "meta", columns: ["key", "value", "updated_at"], rows: [["new", "2", "t"]] },
      { table: "meta", columns: ["key", "value", "updated_at"], rows: [["bad", null, "t"]] }, // NOT NULL
    ];
    await expect(stub.importData(bad, { reset: true })).rejects.toThrow(/NOT NULL/);
    expect(await getMeta(d, "old")).toBe("1"); // the reset was rolled back too
    await stub.importData(bad.slice(0, 1), { reset: true });
    expect(await getMeta(d, "old")).toBeNull();
    expect(await getMeta(d, "new")).toBe("2");
  });

  it("refuses an unknown table or column", async () => {
    const stub = tripAdmin(env, "hk-refuse");
    await expect(stub.importData([{ table: "sqlite_master", columns: ["name"], rows: [["x"]] }])).rejects.toThrow(/unknown table/);
    await expect(stub.importData([{ table: "meta", columns: ["nope"], rows: [["x"]] }])).rejects.toThrow(/no column nope/);
  });
});

describe("destroy", () => {
  it("refuses a wrong or empty confirmation and leaves the data alone", async () => {
    const d = tripDb(env, "hk-guard");
    await setMeta(d, "k", "v");
    const stub = tripAdmin(env, "hk-guard");
    await expect(stub.destroy("")).rejects.toThrow(/destroy refused/);
    await expect(stub.destroy("hk-other")).rejects.toThrow(/destroy refused/);
    expect(await getMeta(d, "k")).toBe("v");
  });

  it("with the trip's own id, deletes everything; the object then starts empty and migrated", async () => {
    const d = tripDb(env, "hk-gone");
    await setMeta(d, "k", "v");
    expect(await tripAdmin(env, "hk-gone").destroy("hk-gone")).toEqual({ destroyed: true });
    expect(await getMeta(d, "k")).toBeNull(); // re-opened: schema again, no data
    expect((await tripAdmin(env, "hk-gone").stats()).rows).toBeLessThan(5);
  });

  it("refuses an object that was not addressed by name", async () => {
    const stub = env.TRIP_DB.get(env.TRIP_DB.newUniqueId());
    expect(await stub.destroy("anything")).toEqual({ ok: false, error: expect.stringMatching(/destroy refused/) });
  });
});
