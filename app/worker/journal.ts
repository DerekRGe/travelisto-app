/** The trip journal: travelers post experiences, food and hotels with photos; family read. */
import { z } from "zod";
import { JOURNAL_OWNER_HEADER, JOURNAL_OWNER_MISMATCH } from "../src/shared/journal-owner";
import { JOURNAL_CAPTION_HEADER, JOURNAL_CAPTION_MAX, JOURNAL_ITEM_KINDS, JOURNAL_ITEMS_PER_POST, JOURNAL_KINDS, JOURNAL_PHOTO_ID_USED, JOURNAL_PHOTO_MAX_BYTES, JOURNAL_PHOTO_TYPES, JOURNAL_PHOTOS_PER_POST, JOURNAL_PHOTOS_PER_SHARED_POST, JOURNAL_POST_ID_USED, LANGS, type Comment, type JournalItem, type JournalItemKind, type JournalPost, type Lang } from "../src/shared/api";
import { deleteQueuedObject, queueR2Delete } from "./attachments";
import { isAdmin } from "./auth";
import { all, newId, now } from "./db";
import type { App, Ctx, Env } from "./env";
import { BodyTooLarge, err, isoDate, parse, readAtMost } from "./http";
import { queueJournalPost } from "./notify-triggers";
import { withinRateLimit } from "./ratelimit";
import { forgetSocial, registerJournalSocialRoutes, retryJournalTranslations, socialFor, sourceLang, translateJournalText, visibleInFeed } from "./journal-social";
import { log } from "./log";
import { fencedTripWrite } from "./trip-life";
import { nameOf } from "./people";
import { tripData } from "./trip-context";
import { hasFiles, tripFiles } from "./files";

/** What a newly visible post looks like to whoever is told about it. */
export interface PublishedPost {
  id: string;
  author: string;
  trip_date: string;
  /** The words (may be empty: a photos-only post). */
  body: string;
  travelers_only: boolean;
  /** How many photos it has so far. */
  photos: number;
}

/**
 * Called once a post becomes visible in the journal: when its words are saved, or, for a photos-only post, when its
 * first photo is ready. Runs inside waitUntil and must never throw. Wave 3 (wrap-notify) fills this in to tell family
 * (`notify(env, { kind: "journal-post", … })`); check `post.travelers_only` before telling anyone but the travelers.
 */
export async function onPostPublished(env: Env, post: PublishedPost): Promise<void> {
  await queueJournalPost(env, post);
}
const published = (env: Env, post: PublishedPost) => onPostPublished(env, post).catch((e) => log.error("journal.followup_failed", e, { step: "publish_hook" }));

// The phone makes the ids, so a post or photo resent after a dropped connection lands only once.
const clientId = z.string().regex(/^[a-z0-9-]{8,64}$/);
const linkedItem = z.object({ id: z.string().min(1).max(100), kind: z.enum(JOURNAL_ITEM_KINDS), name: z.string().trim().min(1).max(200), name_local: z.string().trim().max(200).optional() }).strict();
const newPost = z
  .object({
    id: clientId,
    trip_date: isoDate,
    kind: z.enum(JOURNAL_KINDS).nullable().default(null),
    /** Current phones send `items`; posts written (and queued) before that send one `item`. */
    items: z.array(linkedItem).max(JOURNAL_ITEMS_PER_POST).optional(),
    item: linkedItem.nullable().optional(),
    /** Optional: a post can be photos only (B4). */
    body: z.string().trim().max(4000).default(""),
    travelers_only: z.boolean().default(false),
    /** The writer's app language: the best guess for words too short to tell. */
    lang: z.enum(LANGS).optional(),
  })
  .strict();

type ItemColumns = { item_id: string | null; item_kind: JournalItemKind | null; item_name: string | null; item_name_local: string | null };
type PostRow = Omit<JournalPost, "photos" | "travelers_only" | "item" | "items" | "lang"> & { author_id: string; travelers_only: number; lang: string | null } & ItemColumns;
type LinkRow = { post_id: string } & ItemColumns;
const toItem = (r: ItemColumns): JournalItem | null =>
  r.item_id && r.item_kind && r.item_name ? { id: r.item_id, kind: r.item_kind, name: r.item_name, ...(r.item_name_local ? { name_local: r.item_name_local } : {}) } : null;
/** Each item once, in the order given. */
const distinctItems = (items: JournalItem[]) => items.filter((x, i) => items.findIndex((y) => y.id === x.id) === i);
const travelersOnly = (c: Ctx) => (c.get("role") === "traveler" ? null : err(c, 403, "Only the travelers can post"));
const canSee = (c: Ctx, row: { travelers_only: number }) => c.get("role") === "traveler" || !row.travelers_only;

/** A current phone says whose post this is; a different signed-in account (another tab changed it) doesn't get to publish it. Old clients send nothing. */
function wrongOwner(c: Ctx) {
  const expected = c.req.header(JOURNAL_OWNER_HEADER)?.trim().toLowerCase();
  return expected && expected !== c.get("email").toLowerCase() ? c.json({ error: "A different account is signed in now", code: JOURNAL_OWNER_MISMATCH }, 409) : null;
}

/** An upload that hasn't finished after this long won't: its slot and object are cleaned up. */
const STALE_UPLOAD_MS = 60 * 60 * 1000;
const QUEUE_PENDING_DELETE = "INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at) SELECT r2_key,id,? FROM journal_photos WHERE id=? AND status='pending' ON CONFLICT(r2_key) DO NOTHING";

/**
 * Give back the slot of an upload that failed, and remove what it stored. Only while the row is still pending: retries
 * share an object, so one that already finished keeps it. If D1 is down the row stays pending for the sweep.
 */
async function releaseUpload(env: Env, photoId: string) {
  let key: string | undefined;
  try {
    key = (await tripData().prepare("SELECT r2_key FROM journal_photos WHERE id=? AND status='pending'").bind(photoId).first<{ r2_key: string }>())?.r2_key;
    if (!key) return;
    const [queued] = await tripData().batch([tripData().prepare(QUEUE_PENDING_DELETE).bind(now(), photoId), tripData().prepare("DELETE FROM journal_photos WHERE id=? AND status='pending'").bind(photoId)]);
    if (!queued.meta.changes) return;
  } catch (e) {
    log.error("journal.followup_failed", e, { step: "upload_discard" });
    return;
  }
  await deleteQueuedObject(env, key);
}

/** The cron's half of the above: uploads that were interrupted. Their objects go through the shared deletion queue. */
export async function sweepJournalUploads(env: Env): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_UPLOAD_MS).toISOString();
  const rows = await all<{ id: string; r2_key: string }>(tripData(), "SELECT id,r2_key FROM journal_photos WHERE status='pending' AND created_at<? ORDER BY created_at LIMIT 20", cutoff);
  let failed = 0;
  let first: unknown;
  for (const row of rows) {
    try {
      // Queues only while the row is still pending, so an upload that finished at the last moment is safe.
      await tripData().batch([
        tripData().prepare("INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at) SELECT r2_key,id,? FROM journal_photos WHERE id=? AND status='pending' AND created_at<? ON CONFLICT(r2_key) DO NOTHING").bind(now(), row.id, cutoff),
        tripData().prepare("DELETE FROM journal_photos WHERE id=? AND status='pending' AND created_at<?").bind(row.id, cutoff),
      ]);
    } catch (e) {
      if (!failed++) first = e;
    }
  }
  if (failed) log.error("journal.followup_failed", first, { step: "upload_sweep", count: failed });
  return rows.length - failed;
}

function captionFrom(header: string | undefined): string | null | undefined {
  if (!header) return null;
  let text: string;
  try {
    // Control characters are never part of a description.
    text = decodeURIComponent(header).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  } catch {
    return undefined;
  }
  return text.length > JOURNAL_CAPTION_MAX ? undefined : text || null;
}

/** A photo is in: translate its caption, and a photos-only post becomes visible with its first photo. Never throws. */
async function afterPhoto(env: Env, postId: string, photoId: string, caption: string | null, post: { author: string; trip_date: string; body: string; travelers_only: number; lang: string | null }) {
  try {
    if (caption) await translateJournalText(env, "caption", photoId, caption, post.lang);
    if (post.body.trim()) return;
    const ready = await tripData().prepare("SELECT COUNT(*) AS n FROM journal_photos WHERE post_id=? AND status='ready'").bind(postId).first<{ n: number }>();
    if (ready?.n === 1) await published(env, { id: postId, author: post.author, trip_date: post.trip_date, body: "", travelers_only: !!post.travelers_only, photos: 1 });
  } catch (e) {
    log.error("journal.followup_failed", e, { step: "photo_followup" });
  }
}

export function registerJournalRoutes(app: App) {
  registerJournalSocialRoutes(app); // reactions, replies, last seen (family too: worker/auth.ts)
  app.get("/journal", async (c) => {
    // ?as=family: a traveler using "View as family" sees just what family would.
    const family = c.get("role") !== "traveler" || c.req.query("as") === "family";
    // A photos-only post shows once its first photo is in.
    const posts = await all<PostRow>(tripData(), `SELECT * FROM journal_posts p WHERE ${visibleInFeed(family)} ORDER BY created_at DESC LIMIT 300`);
    // An upload that isn't finished has no photo to show yet.
    const photos = await all<{ id: string; post_id: string; caption: string | null; added_by_id: string | null }>(
      tripData(),
      "SELECT id,post_id,caption,added_by_id FROM journal_photos WHERE status='ready' ORDER BY created_at,id",
    );
    const social = await socialFor(c, new Set(posts.map((p) => p.id)), family);
    const traveler = c.get("role") === "traveler" && !family;
    // Anything that didn't translate gets another (bounded) try, without holding up this answer.
    c.executionCtx.waitUntil(retryJournalTranslations(c.env, { limit: 2, olderThanMs: 2 * 60_000 }));
    const links = await all<LinkRow>(tripData(), "SELECT post_id,item_id,item_kind,item_name,item_name_local FROM journal_post_items ORDER BY post_id,position");
    const linked = new Map<string, JournalItem[]>();
    for (const l of links) {
      const x = toItem(l);
      if (x) linked.set(l.post_id, [...(linked.get(l.post_id) ?? []), x]);
    }
    const me = c.get("userId");
    return c.json({
      seen: social.seen,
      posts: posts.map(({ author_id, travelers_only, item_id, item_kind, item_name, item_name_local, lang, ...p }) => {
        const mine = photos.filter((x) => x.post_id === p.id);
        const captions = Object.fromEntries(mine.flatMap((x) => (x.caption ? [[x.id, x.caption]] : [])));
        // Credit for photos someone other than the author added; the caller may remove their own, or all on their post.
        const photoBy = Object.fromEntries(mine.flatMap((x) => (x.added_by_id && x.added_by_id !== author_id ? [[x.id, nameOf(x.added_by_id)]] : [])));
        const removable = traveler ? mine.filter((x) => author_id === me || x.added_by_id === me).map((x) => x.id) : [];
        const translated = social.translated(p.id, mine.map((x) => x.id));
        const reactions = social.reactions(p.id);
        const replies = social.replies(p.id);
        // A post written by an older Worker (during a rollback) has only the columns.
        const first = toItem({ item_id, item_kind, item_name, item_name_local });
        const items = linked.get(p.id) ?? (first ? [first] : []);
        return {
          ...p,
          author: nameOf(author_id),
          author_id,
          items,
          item: items[0] ?? null,
          travelers_only: !!travelers_only,
          mine: author_id === me,
          photos: mine.map((x) => x.id),
          ...(Object.keys(captions).length ? { captions } : {}),
          ...(Object.keys(photoBy).length ? { photo_by: photoBy } : {}),
          ...(removable.length ? { removable } : {}),
          lang: (lang as Lang | null) ?? null,
          ...(translated ? { translated } : {}),
          reactions,
          replies,
        } satisfies JournalPost;
      }),
    });
  });

  app.post("/journal", async (c) => {
    const denied = wrongOwner(c) ?? travelersOnly(c);
    if (denied) return denied;
    const [body, bad] = await parse(c, newPost);
    if (bad) return bad;
    const items = distinctItems(body.items ?? (body.item ? [body.item] : []));
    const first = items[0];
    const me = c.get("userId");
    // One batch: the post and its links land together. A resend adds nothing. Links are written only while the
    // post is this author's, never onto someone else's post that happens to share the id.
    const [added] = await tripData().batch([
      tripData().prepare("INSERT OR IGNORE INTO journal_posts (id,author,author_id,trip_date,kind,item_id,item_kind,item_name,item_name_local,body,travelers_only,created_at,lang) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(
        body.id,
        "", // the name is read from the roster (worker/people.ts), never stored beside the id
        me,
        body.trip_date,
        body.kind,
        first?.id ?? null,
        first?.kind ?? null,
        first?.name ?? null,
        first?.name_local ?? null,
        body.body,
        body.travelers_only ? 1 : 0,
        now(),
        body.body ? sourceLang(body.body, body.lang) : (body.lang ?? null),
      ),
      ...items.map((x, position) =>
        tripData().prepare(
          "INSERT OR IGNORE INTO journal_post_items (post_id,item_id,item_kind,item_name,item_name_local,position) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM journal_posts WHERE id=? AND author_id=?)",
        ).bind(body.id, x.id, x.kind, x.name, x.name_local ?? null, position, body.id, me),
      ),
    ]);
    // Already there: fine when it's this person's own resend, but never report someone else's post as saved.
    if (!added.meta.changes) {
      const existing = await tripData().prepare("SELECT author_id FROM journal_posts WHERE id=?").bind(body.id).first<{ author_id: string }>();
      if (existing && existing.author_id !== me) return c.json({ error: "That post id is already in use", code: JOURNAL_POST_ID_USED }, 409);
    } else if (body.body) {
      // Words make it visible now; a photos-only post becomes visible with its first photo (below).
      c.executionCtx.waitUntil(
        Promise.all([
          translateJournalText(c.env, "post", body.id, body.body, body.lang),
          published(c.env, { id: body.id, author: c.get("user"), trip_date: body.trip_date, body: body.body, travelers_only: body.travelers_only, photos: 0 }),
        ]),
      );
    }
    return c.json({ id: body.id }, 201);
  });

  app.put("/journal/:id/photos/:photo", async (c) => {
    const denied = wrongOwner(c) ?? travelersOnly(c);
    if (denied) return denied;
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    const photo = clientId.safeParse(c.req.param("photo"));
    if (!photo.success) return err(c, 400, "Invalid photo id");
    const caption = captionFrom(c.req.header(JOURNAL_CAPTION_HEADER));
    if (caption === undefined) return err(c, 400, "Invalid caption");
    const postId = c.req.param("id");
    const me = c.get("userId");
    // Any traveler can add photos to any post: a shared entry for that day or stop, each photo credited to its adder.
    const post = await tripData().prepare("SELECT author_id,trip_date,body,travelers_only,lang FROM journal_posts WHERE id=?")
      .bind(postId)
      .first<{ author_id: string; trip_date: string; body: string; travelers_only: number; lang: string | null }>();
    if (!post) return err(c, 404, "Not found");
    const usedElsewhere = () => c.json({ error: "That photo id is already in use", code: JOURNAL_PHOTO_ID_USED }, 409);
    const readRow = () =>
      tripData().prepare("SELECT post_id,status,r2_key,added_by_id FROM journal_photos WHERE id=?").bind(photo.data).first<{ post_id: string; status: string; r2_key: string; added_by_id: string | null }>();
    let row = await readRow();
    if (row && (row.post_id !== postId || (row.added_by_id && row.added_by_id !== me))) return usedElsewhere();
    if (row?.status === "ready") return c.json({ id: photo.data }, 200);
    if (!(await withinRateLimit(c.env.DB, `${me}:journal-photos`, 30))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many uploads; try again in a minute");
    }
    const type = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!(JOURNAL_PHOTO_TYPES as readonly string[]).includes(type)) return err(c, 415, "Only photos can be added");
    let bytes: Uint8Array;
    try {
      bytes = await readAtMost(c.req.raw.body, JOURNAL_PHOTO_MAX_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return err(c, 413, "That photo is too large");
      throw e;
    }
    if (!bytes.byteLength) return err(c, 400, "The file is empty");
    // The body may have taken minutes: the trip is asked again, fresh, before the write and after it (Q.17, worker/trip-life.ts).
    return fencedTripWrite(c, async () => {
      if (!row) {
        // One statement holds the slot: the post is still this author's and there's room, or nothing happens.
        const key = `journal/${postId}/${photo.data}-${newId("v")}`;
        // Room means: this person has fewer than their share on this post, and the post isn't full.
        const reserved = await tripData().prepare(
          `INSERT INTO journal_photos (id,post_id,r2_key,content_type,size,created_at,caption,status,added_by_id)
           SELECT ?,?,?,?,?,?,?,'pending',? WHERE EXISTS (SELECT 1 FROM journal_posts WHERE id=?)
             AND (SELECT COUNT(*) FROM journal_photos WHERE post_id=? AND added_by_id=?) < ?
             AND (SELECT COUNT(*) FROM journal_photos WHERE post_id=?) < ?
           ON CONFLICT(id) DO NOTHING`,
        )
          .bind(photo.data, postId, key, type, bytes.byteLength, now(), caption, me, postId, postId, me, JOURNAL_PHOTOS_PER_POST, postId, JOURNAL_PHOTOS_PER_SHARED_POST)
          .run();
        row = await readRow();
        if (!reserved.meta.changes) {
          // Lost a race with a retry of this same photo, or there's no room, or the post just went.
          if (row && (row.post_id !== postId || (row.added_by_id && row.added_by_id !== me))) return usedElsewhere();
          if (row?.status === "ready") return c.json({ id: photo.data }, 200);
          if (!row) {
            const stillThere = await tripData().prepare("SELECT 1 FROM journal_posts WHERE id=?").bind(postId).first();
            return stillThere ? err(c, 409, `A post can have up to ${JOURNAL_PHOTOS_PER_POST} photos`) : err(c, 404, "Not found");
          }
        }
        if (!row) return err(c, 404, "Not found");
      }
      const key = row.r2_key;
      try {
        await tripFiles(c.env).put(key, bytes, { httpMetadata: { contentType: type } });
        const done = await tripData().prepare("UPDATE journal_photos SET status='ready',content_type=?,size=?,caption=? WHERE id=? AND status='pending'").bind(type, bytes.byteLength, caption, photo.data).run();
        if (done.meta.changes) {
          c.executionCtx.waitUntil(afterPhoto(c.env, postId, photo.data, caption, { ...post, author: nameOf(post.author_id) }));
          return c.json({ id: photo.data }, 201);
        }
      } catch (e) {
        await releaseUpload(c.env, photo.data);
        throw e;
      }
      // The row went while the bytes were on their way: either a retry finished first, or the post was deleted.
      if ((await readRow())?.status === "ready") return c.json({ id: photo.data }, 200);
      await tripFiles(c.env).delete(key).catch((e) => queueR2Delete(tripData(), key, photo.data, e).catch((q) => log.error("journal.followup_failed", q, { step: "orphan_queue" })));
      return err(c, 404, "Not found");
    });
  });

  app.get("/journal/photos/:photo", async (c) => {
    const row = await tripData().prepare("SELECT p.r2_key,p.content_type,j.travelers_only FROM journal_photos p JOIN journal_posts j ON j.id=p.post_id WHERE p.id=? AND p.status='ready'")
      .bind(c.req.param("photo"))
      .first<{ r2_key: string; content_type: string; travelers_only: number }>();
    if (!row || !hasFiles(c.env) || !canSee(c, row)) return err(c, 404, "Not found");
    const obj = await tripFiles(c.env).get(row.r2_key);
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: { "content-type": row.content_type, "cache-control": "private, no-cache", "x-content-type-options": "nosniff" },
    });
  });

  app.delete("/journal/:id", async (c) => {
    const denied = travelersOnly(c);
    if (denied) return denied;
    const id = c.req.param("id");
    const post = await tripData().prepare("SELECT author_id FROM journal_posts WHERE id=?").bind(id).first<{ author_id: string }>();
    if (!post) return c.json({ ok: true });
    if (post.author_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the author can delete this");
    const keys = await all<{ r2_key: string }>(tripData(), "SELECT r2_key FROM journal_photos WHERE post_id=?", id);
    // One transaction: access ends now, and an R2 outage leaves a durable cleanup task (as for attachments).
    await tripData().batch([
      ...forgetSocial(tripData(), id),
      tripData().prepare("INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at) SELECT r2_key,id,? FROM journal_photos WHERE post_id=? ON CONFLICT(r2_key) DO NOTHING").bind(now(), id),
      tripData().prepare("DELETE FROM journal_photos WHERE post_id=?").bind(id),
      tripData().prepare("DELETE FROM journal_post_items WHERE post_id=?").bind(id),
      tripData().prepare("DELETE FROM journal_posts WHERE id=?").bind(id),
    ]);
    await Promise.all(keys.map((k) => deleteQueuedObject(c.env, k.r2_key)));
    return c.json({ ok: true });
  });

  /** Remove one photo: whoever added it, or the post's author (or the admin). */
  app.delete("/journal/:id/photos/:photo", async (c) => {
    const denied = travelersOnly(c);
    if (denied) return denied;
    const postId = c.req.param("id");
    const photoId = c.req.param("photo");
    const row = await tripData().prepare("SELECT p.r2_key,p.added_by_id,j.author_id FROM journal_photos p JOIN journal_posts j ON j.id=p.post_id WHERE p.id=? AND p.post_id=?")
      .bind(photoId, postId)
      .first<{ r2_key: string; added_by_id: string | null; author_id: string }>();
    if (!row) return c.json({ ok: true });
    const me = c.get("userId");
    if (row.added_by_id !== me && row.author_id !== me && !isAdmin(c)) return err(c, 403, "Only whoever added this photo, or the post's author, can remove it");
    await tripData().batch([
      tripData().prepare("DELETE FROM journal_translations WHERE source_kind='caption' AND source_id=?").bind(photoId),
      tripData().prepare("INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at) SELECT r2_key,id,? FROM journal_photos WHERE id=? ON CONFLICT(r2_key) DO NOTHING").bind(now(), photoId),
      tripData().prepare("DELETE FROM journal_photos WHERE id=? AND post_id=?").bind(photoId, postId),
    ]);
    await deleteQueuedObject(c.env, row.r2_key);
    return c.json({ ok: true });
  });

  /**
   * A planning note written as a post: it becomes a comment on its item (travelers only) and the post goes, in one
   * transaction. The comment keeps the author's name and words. Posts with photos stay posts (comments have none).
   * Only a post about exactly one item: a comment lives on one item, and copying it onto each would split the talk.
   */
  app.post("/journal/:id/to-comment", async (c) => {
    const denied = travelersOnly(c);
    if (denied) return denied;
    const id = c.req.param("id");
    const post = await tripData().prepare("SELECT author_id,item_id,body FROM journal_posts WHERE id=?")
      .bind(id)
      .first<{ author_id: string; item_id: string | null; body: string }>();
    if (!post) return err(c, 404, "Not found");
    if (post.author_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the author can move this");
    const links = await all<{ item_id: string }>(tripData(), "SELECT item_id FROM journal_post_items WHERE post_id=? ORDER BY position", id);
    if (links.length > 1) return err(c, 409, "A post about more than one item can't become a comment");
    const target = links[0]?.item_id ?? post.item_id;
    if (!target) return err(c, 409, "Only a post about a plan item can become a comment");
    const photos = await tripData().prepare("SELECT COUNT(*) AS n FROM journal_photos WHERE post_id=?").bind(id).first<{ n: number }>();
    if (photos?.n) return err(c, 409, "A post with photos can't become a comment");
    if (!post.body.trim()) return err(c, 409, "A post without words can't become a comment");
    // Family may have answered it: their replies would have nowhere to go.
    const replies = await tripData().prepare("SELECT COUNT(*) AS n FROM journal_replies WHERE post_id=?").bind(id).first<{ n: number }>();
    if (replies?.n) return err(c, 409, "A post with replies can't become a comment");
    const authorId = post.author_id;
    const comment: Comment = { id: newId("c"), target_id: target, user: nameOf(authorId), body: post.body, created_at: now() };
    // The insert only happens while the post is still there without photos, so a race can't leave both or neither.
    const [added] = await tripData().batch([
      tripData().prepare(
        "INSERT INTO comments (id,target_id,user_id,body,created_at) SELECT ?,?,?,?,? WHERE EXISTS (SELECT 1 FROM journal_posts WHERE id=?) AND NOT EXISTS (SELECT 1 FROM journal_photos WHERE post_id=?)",
      ).bind(comment.id, comment.target_id, authorId, comment.body, comment.created_at, id, id),
      tripData().prepare("DELETE FROM journal_reactions WHERE post_id=? AND NOT EXISTS (SELECT 1 FROM journal_photos WHERE post_id=?)").bind(id, id),
      tripData().prepare("DELETE FROM journal_translations WHERE source_kind='post' AND source_id=? AND NOT EXISTS (SELECT 1 FROM journal_photos WHERE post_id=?)").bind(id, id),
      tripData().prepare("DELETE FROM journal_post_items WHERE post_id=? AND NOT EXISTS (SELECT 1 FROM journal_photos WHERE post_id=?)").bind(id, id),
      tripData().prepare("DELETE FROM journal_posts WHERE id=? AND NOT EXISTS (SELECT 1 FROM journal_photos WHERE post_id=?)").bind(id, id),
    ]);
    if (!added.meta.changes) return err(c, 409, "The post changed; try again");
    return c.json(comment, 201);
  });
}
