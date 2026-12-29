/**
 * The operator's file routes (roadmap 3.12, worker/admin-files.ts) through the real Worker in the Node harness: who may call, which
 * keys, types and sizes are accepted, create-only against replace, listing, the settings read, the log line, and that a file put
 * for one trip is served to that trip's members through the ordinary routes and is invisible to another trip.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATTACHMENT_MAX_BYTES, JOURNAL_PHOTO_MAX_BYTES } from "../src/shared/api";
import { setLogSink } from "../src/shared/log-core";
import { fixtureSettings } from "../src/test/trip-settings";
import { ADMIN_EMAIL, ADMIN_TOKEN, createHarness, FIXTURE_TRIP, type Harness, TRIAGE_TOKEN, USERS } from "./test-harness";

let h: Harness;
const OTHER = { id: "other", host: "other.test" };
const T: string = FIXTURE_TRIP.id;
const emails = Object.entries(USERS).map(([email, v]) => ({ email, family: typeof v !== "string" }));
const TRAVELER = () => emails.find((e) => !e.family && e.email !== ADMIN_EMAIL)!.email;
const FAMILY = () => emails.find((e) => e.family)!.email;

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(OTHER.id, OTHER.host, fixtureSettings());
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  const keys = (await h.files.list({ prefix: "trips/" })).objects.map((o) => o.key);
  if (keys.length) await h.files.delete(keys);
});
afterEach(() => setLogSink(null));

const PDF = "application/pdf";
const put = (trip: string, key: string, body: BodyInit = "pdf bytes", type = PDF, opts: { query?: string; as?: string; headers?: Record<string, string> } = {}) =>
  h.call("PUT", `/api/admin/trips/${trip}/files/${key}${opts.query ?? ""}`, undefined, { as: opts.as ?? ADMIN_EMAIL, raw: body, headers: { "content-type": type, ...(opts.headers ?? {}) } });
const list = (trip: string, query = "", opts: Parameters<Harness["call"]>[3] = { as: ADMIN_EMAIL }) => h.call("GET", `/api/admin/trips/${trip}/files${query}`, undefined, opts);
const TICKET = "uploads/item-1/at-1-ticket.pdf";

describe("who may call", () => {
  it("stores and lists for a platform admin, and for the admin token", async () => {
    expect((await put(T, TICKET)).status).toBe(201);
    const viaToken = await h.call("PUT", `/api/admin/trips/${T}/files/emails/e1/f1-x.pdf`, undefined, { raw: "x", headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": PDF } });
    expect(viaToken.status).toBe(201);
    const l = await list(T, "", { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
    expect(l.status).toBe(200);
    expect(l.json.objects).toEqual([{ key: "emails/e1/f1-x.pdf", size: 1 }, { key: TICKET, size: 9 }]);
    expect(l.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a traveler, a family member, a stranger, the triage token and no identity, on every file route, and writes nothing", async () => {
    const was = h.env.DEV_USER_EMAIL;
    for (const who of [{ as: TRAVELER() }, { as: FAMILY() }, { as: "outsider@example.com" }, { headers: { authorization: `Bearer ${TRIAGE_TOKEN}` } }, { headers: { authorization: "Bearer wrong" } }]) {
      const w = await h.call("PUT", `/api/admin/trips/${T}/files/${TICKET}`, undefined, { ...who, raw: "x", headers: { "content-type": PDF, ...((who as { headers?: Record<string, string> }).headers ?? {}) } });
      expect([401, 403], JSON.stringify(who)).toContain(w.status);
      expect([401, 403]).toContain((await list(T, "", who)).status);
      expect([401, 403]).toContain((await h.call("GET", `/api/admin/trips/${T}/settings`, undefined, who)).status);
      expect([401, 403]).toContain((await h.call("HEAD", `/api/admin/trips/${T}/files/${TICKET}`, undefined, who)).status);
    }
    h.env.DEV_USER_EMAIL = undefined;
    try {
      expect((await h.call("PUT", `/api/admin/trips/${T}/files/${TICKET}`, undefined, { raw: "x", headers: { "content-type": PDF } })).status).toBe(401);
    } finally {
      h.env.DEV_USER_EMAIL = was;
    }
    expect((await h.files.list({ prefix: "trips/" })).objects).toEqual([]);
  });

  it("answers 404 for an unknown or malformed trip id and creates nothing", async () => {
    expect((await put("no-such-trip", TICKET)).status).toBe(404);
    expect((await put("Not%20A%20Trip", TICKET)).status).toBe(404);
    expect((await list("no-such-trip")).status).toBe(404);
    expect((await h.call("GET", "/api/admin/trips/no-such-trip/settings", undefined, { as: ADMIN_EMAIL })).status).toBe(404);
    expect((await h.files.list({ prefix: "trips/" })).objects).toEqual([]);
  });
});

describe("which keys", () => {
  it("accepts the shapes the trip's data references, each under trips/<id>/", async () => {
    for (const [key, type] of [
      [TICKET, PDF],
      ["emails/e-1/f-1-v2-Boarding pass (1).pdf", "image/png"],
      ["journal/p-1/ph-1-vabc", "image/jpeg"],
      ["img/0123456789ab-t.webp", "image/webp"],
    ] as const) {
      const r = await put(T, key.replaceAll(" ", "%20"), "bytes", type);
      expect(r.status, `${key}: ${r.text}`).toBe(201);
      expect(await (await h.files.get(`trips/${T}/${key}`))?.text()).toBe("bytes");
    }
  });

  it("refuses plan/, backups/, shared/, other shapes, traversal, empty segments and long keys, and stores nothing", async () => {
    const bad = [
      "plan/1/plan.json",
      "plan/latest.json",
      "backups/t/2026-01-01.sql.gz",
      "shared/img/0123456789ab-t.webp",
      "trips/other/uploads/a/b.pdf",
      "uploads/a.pdf",
      "uploads/a/b/c.pdf",
      "journal/p-1",
      "img/not-a-photo.webp",
      "img/0123456789ab-x.webp",
      "uploads/../../backups/x/y.sql.gz",
      "uploads/%2e%2e/x/y.pdf",
      "uploads/a%2F..%2Fb/c.pdf",
      "uploads/a//b.pdf",
      "uploads//a/b.pdf",
      "uploads/a/b.pdf/",
      "uploads/a/%00b.pdf",
      "uploads/a/b%5Cc.pdf",
      `uploads/a/${"x".repeat(300)}.pdf`,
      "uploads/a/%E0%A4%A",
      "",
    ];
    for (const key of bad) {
      const r = await put(T, key);
      // (a literal `..` is folded away by the URL parser before routing and is a 404; every other spelling reaches the key check)
      expect([400, 404], `${key}: ${r.text}`).toContain(r.status);
    }
    expect((await h.files.list({})).objects.filter((o) => o.key.startsWith("trips/"))).toEqual([]);
  });

  it("refuses a type the serving route could not return, and one that does not fit the key", async () => {
    expect((await put(T, TICKET, "x", "text/html")).status).toBe(415);
    expect((await put(T, TICKET, "x", "application/octet-stream")).status).toBe(415);
    expect((await put(T, TICKET, "x", "")).status).toBe(415);
    expect((await put(T, "journal/p-1/ph-1", "x", PDF)).status).toBe(415); // a journal photo is a photo
    expect((await put(T, "img/0123456789ab-t.webp", "x", "image/png")).status).toBe(415);
    expect((await put(T, TICKET, "x", "APPLICATION/PDF; charset=x")).status).toBe(201); // parameters and case are not the type
  });

  it("holds each category to its own size cap and refuses an empty body", async () => {
    expect((await put(T, TICKET, new Uint8Array(ATTACHMENT_MAX_BYTES + 1))).status).toBe(413);
    expect((await put(T, "journal/p-1/ph-1", new Uint8Array(JOURNAL_PHOTO_MAX_BYTES + 1), "image/webp")).status).toBe(413);
    expect((await put(T, "img/0123456789ab-t.webp", new Uint8Array(2 * 1024 * 1024 + 1), "image/webp")).status).toBe(413);
    expect((await put(T, TICKET, new Uint8Array(0))).status).toBe(400);
    expect((await put(T, TICKET, new Uint8Array(ATTACHMENT_MAX_BYTES))).status).toBe(201);
    expect((await h.files.list({ prefix: `trips/${T}/img/` })).objects).toEqual([]);
  });
});

describe("create-only and replace", () => {
  it("answers 409 for a key that exists, leaves it as it was, and overwrites only with ?replace=1", async () => {
    expect((await put(T, TICKET, "first")).status).toBe(201);
    const again = await put(T, TICKET, "second");
    expect(again.status).toBe(409);
    expect(await (await h.files.get(`trips/${T}/${TICKET}`))?.text()).toBe("first");
    const replaced = await put(T, TICKET, "third!", PDF, { query: "?replace=1" });
    expect(replaced.status).toBe(200);
    expect(replaced.json).toEqual({ stored: true, size: 6, replaced: true });
    expect(await (await h.files.get(`trips/${T}/${TICKET}`))?.text()).toBe("third!");
    expect((await put(T, "uploads/item-2/new.pdf", "n", PDF, { query: "?replace=1" })).json.replaced).toBe(false);
  });
});

describe("listing and head", () => {
  it("lists a prefix with sizes, pages, and never another trip's keys", async () => {
    for (let i = 0; i < 3; i++) await put(T, `uploads/item-1/f${i}-a.pdf`, "x".repeat(i + 1));
    await put(OTHER.id, "uploads/item-1/theirs.pdf");
    await h.files.put(`trips/${T}/plan/1/plan.json`, "{}");
    const all = await list(T);
    expect(all.json.objects.map((o: { key: string }) => o.key)).toEqual(["plan/1/plan.json", "uploads/item-1/f0-a.pdf", "uploads/item-1/f1-a.pdf", "uploads/item-1/f2-a.pdf"]);
    const sub = await list(T, "?prefix=uploads/item-1/f1");
    expect(sub.json.objects).toEqual([{ key: "uploads/item-1/f1-a.pdf", size: 2 }]);
    expect(sub.json.truncated).toBe(false);
    expect((await list(T, "?prefix=../")).status).toBe(400);
    expect((await list(T, "?prefix=uploads/../..")).status).toBe(400);
    expect((await list(T, "?prefix=%00")).status).toBe(400);
    expect((await list(OTHER.id)).json.objects).toEqual([{ key: "uploads/item-1/theirs.pdf", size: 9 }]);
  });

  it("answers HEAD for one key with its size and type, 404 when absent", async () => {
    await put(T, TICKET, "12345");
    const head = await h.call("HEAD", `/api/admin/trips/${T}/files/${TICKET}`, undefined, { as: ADMIN_EMAIL });
    expect(head.status).toBe(200);
    expect(head.headers.get("x-file-size")).toBe("5");
    expect(head.headers.get("x-file-type")).toBe(PDF);
    expect((await h.call("GET", `/api/admin/trips/${T}/files/${TICKET}`, undefined, { as: ADMIN_EMAIL })).json).toEqual({ size: 5, contentType: PDF });
    expect((await h.call("HEAD", `/api/admin/trips/${T}/files/uploads/item-1/none.pdf`, undefined, { as: ADMIN_EMAIL })).status).toBe(404);
    expect((await h.call("HEAD", `/api/admin/trips/${OTHER.id}/files/${TICKET}`, undefined, { as: ADMIN_EMAIL })).status).toBe(404);
  });

  it("has no way to delete: DELETE and POST on a file key are not routes", async () => {
    await put(T, TICKET);
    for (const m of ["DELETE", "POST", "PATCH"]) expect([404, 405], m).toContain((await h.call(m, `/api/admin/trips/${T}/files/${TICKET}`, undefined, { as: ADMIN_EMAIL })).status);
    expect(await h.files.head(`trips/${T}/${TICKET}`)).not.toBeNull();
  });
});

describe("the trip's settings", () => {
  it("are read by id with the admin token, whatever the hostname, and are the trip's own", async () => {
    const mine = await h.call("GET", `/api/admin/trips/${T}/settings`, undefined, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` }, host: OTHER.host });
    expect(mine.status).toBe(200);
    expect(mine.json.name).toBe(fixtureSettings().name);
    expect(mine.headers.get("cache-control")).toBe("no-store");
  });
});

describe("what is stored is served, to that trip only", () => {
  const seedAttachment = (trip: string, key: string) =>
    h.tripDbFor(trip).prepare("INSERT INTO attachments (id,target_id,user_id,filename,content_type,size,r2_key,created_at) VALUES ('at-1','item-1','seed-alex','ticket.pdf','application/pdf',7,?,'t')").bind(key).run();
  const seedPhoto = async (trip: string, key: string) => {
    await h.tripDbFor(trip).prepare("INSERT INTO journal_posts (id,author,author_id,trip_date,body,travelers_only,created_at) VALUES ('j-1','Alex','seed-alex','2027-02-10','post',0,'t')").run();
    await h.tripDbFor(trip).prepare("INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at) VALUES ('ph-1','j-1',?,'image/webp',3,'t')").bind(key).run();
  };

  it("opens a ticket and a journal photo put under their old keys, through the ordinary routes", async () => {
    await seedAttachment(T, TICKET);
    await seedPhoto(T, "journal/j-1/ph-1");
    expect((await h.call("GET", "/api/attachments/at-1", undefined, { as: TRAVELER() })).status).toBe(404); // not yet stored
    expect((await put(T, TICKET, "ticket!")).status).toBe(201);
    expect((await put(T, "journal/j-1/ph-1", "pic", "image/webp")).status).toBe(201);
    const t = await h.call("GET", "/api/attachments/at-1", undefined, { as: TRAVELER() });
    expect(t.status).toBe(200);
    expect(t.text).toBe("ticket!");
    const p = await h.call("GET", "/api/journal/photos/ph-1", undefined, { as: TRAVELER() });
    expect(p.status).toBe(200);
    expect(p.text).toBe("pic");
    expect((await h.call("GET", "/api/attachments/at-1", undefined, { as: FAMILY() })).status).toBe(403); // the usual rules still decide who
  });

  it("is invisible to another trip, whose row names the same key", async () => {
    await seedAttachment(OTHER.id, TICKET);
    await put(T, TICKET, "ticket!");
    const other = await h.call("GET", "/api/attachments/at-1", undefined, { as: ADMIN_EMAIL, host: OTHER.host });
    expect(other.status).toBe(404);
    expect((await h.files.head(`trips/${OTHER.id}/${TICKET}`))).toBeNull();
  });
});

describe("the log line", () => {
  it("carries the kind of file and its size, never the key, the name or the bytes", async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(JSON.stringify(l)));
    await put(T, "uploads/item-1/at-1-Secret Name.pdf", "private contents");
    const put1 = lines.find((l) => l.includes("admin.file_put"));
    expect(put1).toBeTruthy();
    expect(put1).toContain('"category":"attachment"');
    expect(put1).toContain('"bytes":16');
    for (const leak of ["Secret", "item-1", "private contents", "uploads"]) expect(lines.join("\n"), leak).not.toContain(leak);
  });
});
