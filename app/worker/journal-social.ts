/**
 * The journal as a conversation (post-trip review B4, F1, F3, F4; migration 0035).
 *
 * - Reactions and short replies on posts. This is the first thing family members may write: worker/auth.ts lets
 *   them reach exactly these routes, and every route here first asks whether the caller may see the post at all.
 *   A post they can't see answers 404, the same as one that doesn't exist, so its existence never leaks.
 * - "Last seen" per person (server-side, so it follows them across devices) and the counts of what's new.
 * - Translations of posts, captions and replies into the other language, made once when written. Translation
 *   fails soft: the original shows, and the cron (or a later read) tries again a bounded number of times.
 */
import { z } from "zod";
import { detectLang } from "../src/shared/detect-lang";
import { factsKept } from "../src/shared/facts";
import { JOURNAL_REACTION_KEYS, JOURNAL_REPLY_MAX, LANGS, type JournalActivity, type JournalReaction, type JournalReactionKey, type JournalReply, type JournalSeen, type Lang } from "../src/shared/api";
import { all, now } from "./db";
import type { App, Ctx, Env } from "./env";
import { err, parse } from "./http";
import { commit, commitIfChanged, operation } from "./idempotency";
import { withinRateLimit } from "./ratelimit";
import { FactsChanged, machineTranslate, sha256 } from "./translate";
import { log } from "./log";
import { nameOf } from "./people";
import { tripData } from "./trip-context";

const clientId = z.string().regex(/^[a-z0-9-]{8,64}$/);
/** Reactions and replies per person per minute (on top of the general change limit). */
export const JOURNAL_SOCIAL_PER_MINUTE = 30;
/** A translation that keeps failing is given up after this many tries; the original shows. */
export const TRANSLATE_MAX_ATTEMPTS = 3;

const isTraveler = (c: Ctx) => c.get("role") === "traveler";

/**
 * The post, if the caller may see it: travelers see every post, family only those not marked travelers-only.
 * Anything else is "not found", never "forbidden".
 */
async function visiblePost(c: Ctx, id: string) {
  const row = await tripData().prepare("SELECT id,author_id,travelers_only FROM journal_posts WHERE id=?").bind(id).first<{ id: string; author_id: string; travelers_only: number }>();
  if (!row || (row.travelers_only && !isTraveler(c))) return null;
  return row;
}

async function overLimit(c: Ctx) {
  if (await withinRateLimit(c.env.DB, `${c.get("email")}:journal-social`, JOURNAL_SOCIAL_PER_MINUTE)) return null;
  c.header("Retry-After", "60");
  return err(c, 429, "Too many reactions and replies; try again in a minute");
}

const reactionKey = z.enum(JOURNAL_REACTION_KEYS as [JournalReactionKey, ...JournalReactionKey[]]);
const newReply = z.object({ id: clientId, body: z.string().trim().min(1).max(JOURNAL_REPLY_MAX), lang: z.enum(LANGS).optional() }).strict();
const isoStamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const seenBody = z.object({ feed: isoStamp.optional(), activity: isoStamp.optional() }).strict();

// ---------- translations ----------
export type TranslationKind = "post" | "caption" | "reply";

/** The language something was written in: what the words say, else what the writer's app was set to, else English. */
export const sourceLang = (text: string, prior?: string | null): Lang => detectLang(text) ?? ((LANGS as readonly string[]).includes(prior ?? "") ? (prior as Lang) : "en");

async function translateOne(env: Env, kind: TranslationKind, id: string, text: string, hash: string, to: Lang) {
  const db = tripData();
  const row = await db
    .prepare("SELECT status,source_hash,attempts FROM journal_translations WHERE source_kind=? AND source_id=? AND target_lang=?")
    .bind(kind, id, to)
    .first<{ status: string; source_hash: string; attempts: number }>();
  const same = row?.source_hash === hash;
  if (same && (row.status === "ready" || row.status === "refused" || row.attempts >= TRANSLATE_MAX_ATTEMPTS)) return;
  const attempts = same ? row.attempts : 0;
  const save = (status: string, out: string | null, tries: number) =>
    db
      .prepare(
        `INSERT INTO journal_translations (source_kind,source_id,target_lang,source_hash,text,status,attempts,updated_at) VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(source_kind,source_id,target_lang) DO UPDATE SET source_hash=excluded.source_hash,text=excluded.text,status=excluded.status,attempts=excluded.attempts,updated_at=excluded.updated_at`,
      )
      .bind(kind, id, to, hash, out, status, tries, now())
      .run();
  // Tap-to-translate may already have done this text.
  const cached = await db
    .prepare("SELECT text FROM translations WHERE source_hash=? AND target_lang=?")
    .bind(await sha256(text), to)
    .first<{ text: string }>()
    .catch(() => null);
  if (cached && factsKept(text, cached.text)) return save("ready", cached.text, attempts);
  // No Workers AI here (local dev): wait, without using up a try.
  if (!env.AI) return save("pending", null, attempts);
  try {
    return save("ready", await machineTranslate(env.AI, text, to), attempts + 1);
  } catch (e) {
    log.warn("journal.translation_failed", { kind, lang: to, refused: e instanceof FactsChanged }, { err: e });
    return save(e instanceof FactsChanged ? "refused" : "failed", null, attempts + 1);
  }
}

/**
 * Translate a post, caption or reply into every language it isn't written in. Never throws: a failure is recorded
 * and retried later (retryJournalTranslations), and readers see the original meanwhile.
 */
export async function translateJournalText(env: Env, kind: TranslationKind, id: string, text: string, prior?: string | null) {
  const words = text.trim();
  if (!words) return;
  try {
    const from = sourceLang(words, prior);
    const hash = await sha256(`${kind}:${words}`);
    for (const to of LANGS) if (to !== from) await translateOne(env, kind, id, words, hash, to);
  } catch (e) {
    log.error("db.write_failed", e, { part: "journal_translation" });
  }
}

/** The words of one thing to translate, and its writer's language. */
async function sourceOf(env: Env, kind: TranslationKind, id: string) {
  const sql =
    kind === "post"
      ? "SELECT body AS text, lang FROM journal_posts WHERE id=?"
      : kind === "reply"
        ? "SELECT body AS text, lang FROM journal_replies WHERE id=?"
        : "SELECT ph.caption AS text, p.lang AS lang FROM journal_photos ph JOIN journal_posts p ON p.id=ph.post_id WHERE ph.id=? AND ph.status='ready'";
  return tripData().prepare(sql).bind(id).first<{ text: string | null; lang: string | null }>();
}

/**
 * Try again what didn't translate (bounded: a few tries each, `limit` per run), and, with `backfill`, translate
 * what never was (posts from before this, or written while translation was down). The cron runs both; a read
 * of the journal retries only.
 */
/**
 * Retry failed or pending translations, and (`backfill`) translate what has none yet: at most `limit` of each and
 * `budgetMs` of time per call; what's left waits for the next tick. Returns how many it translated or tidied.
 */
export async function retryJournalTranslations(env: Env, { limit = 5, backfill = false, olderThanMs = 0, budgetMs = Infinity } = {}): Promise<number> {
  const t0 = Date.now();
  let done = 0;
  try {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    const rows = await all<{ source_kind: TranslationKind; source_id: string }>(
      tripData(),
      "SELECT source_kind,source_id FROM journal_translations WHERE status IN ('pending','failed') AND attempts<? AND updated_at<=? ORDER BY updated_at LIMIT ?",
      TRANSLATE_MAX_ATTEMPTS,
      cutoff,
      limit,
    );
    const todo = rows.map((r) => [r.source_kind, r.source_id] as const);
    if (backfill) {
      const missing = (kind: TranslationKind, sql: string) => all<{ id: string }>(tripData(), `${sql} AND NOT EXISTS (SELECT 1 FROM journal_translations t WHERE t.source_kind='${kind}' AND t.source_id=x.id) LIMIT ?`, limit);
      for (const r of await missing("post", "SELECT id FROM journal_posts x WHERE body<>''")) todo.push(["post", r.id]);
      for (const r of await missing("caption", "SELECT id FROM journal_photos x WHERE status='ready' AND caption IS NOT NULL AND caption<>''")) todo.push(["caption", r.id]);
      for (const r of await missing("reply", "SELECT id FROM journal_replies x WHERE body<>''")) todo.push(["reply", r.id]);
    }
    for (const [kind, id] of todo.slice(0, limit * 2)) {
      if (Date.now() - t0 >= budgetMs) break;
      const src = await sourceOf(env, kind, id);
      if (src?.text) await translateJournalText(env, kind, id, src.text, src.lang);
      else await tripData().prepare("DELETE FROM journal_translations WHERE source_kind=? AND source_id=?").bind(kind, id).run();
      done++;
    }
  } catch (e) {
    log.error("journal.translation_retry_failed", e);
  }
  return done;
}

/** Remove the translations of a post and everything on it (its captions and replies). Statements for a batch. */
const forgetTranslations = (db: D1Database, postId: string) => [
  db.prepare("DELETE FROM journal_translations WHERE source_kind='post' AND source_id=?").bind(postId),
  db.prepare("DELETE FROM journal_translations WHERE source_kind='caption' AND source_id IN (SELECT id FROM journal_photos WHERE post_id=?)").bind(postId),
  db.prepare("DELETE FROM journal_translations WHERE source_kind='reply' AND source_id IN (SELECT id FROM journal_replies WHERE post_id=?)").bind(postId),
];
/** Everything social on a post, for the batch that deletes it (run before the photo rows go). */
export const forgetSocial = (db: D1Database, postId: string) => [
  ...forgetTranslations(db, postId),
  db.prepare("DELETE FROM journal_reactions WHERE post_id=?").bind(postId),
  db.prepare("DELETE FROM journal_replies WHERE post_id=?").bind(postId),
];

// ---------- what the feed shows ----------
type Translated = Map<string, Partial<Record<Lang, string>>>;
const tkey = (kind: TranslationKind, id: string) => `${kind}:${id}`;

/** Reactions, replies and translations for the posts in the feed, and the caller's "last seen". */
export async function socialFor(c: Ctx, postIds: Set<string>, asFamily = false) {
  const db = tripData();
  const me = c.get("userId");
  // "View as family": a traveler sees what family would, so no traveler-only rights either.
  const traveler = isTraveler(c) && !asFamily;
  const [reactions, replies, translations, seen] = await Promise.all([
    all<{ post_id: string; user_id: string; reaction: JournalReactionKey }>(db, "SELECT post_id,user_id,reaction FROM journal_reactions ORDER BY created_at"),
    all<{ id: string; post_id: string; author_id: string; role: string; body: string; lang: string | null; created_at: string }>(db, "SELECT * FROM journal_replies ORDER BY created_at"),
    all<{ source_kind: TranslationKind; source_id: string; target_lang: Lang; text: string }>(db, "SELECT source_kind,source_id,target_lang,text FROM journal_translations WHERE status='ready' AND text IS NOT NULL"),
    seenFor(c),
  ]).catch((e) => {
    // The posts themselves still show if the social tables can't be read.
    log.warn("db.read_degraded", { part: "journal_social" }, { err: e });
    return [[], [], [], { feed: null, activity: null }] as const;
  });
  const translated: Translated = new Map();
  for (const t of translations) translated.set(tkey(t.source_kind, t.source_id), { ...translated.get(tkey(t.source_kind, t.source_id)), [t.target_lang]: t.text });

  const reactionsBy = new Map<string, JournalReaction[]>();
  for (const r of reactions) {
    if (!postIds.has(r.post_id)) continue;
    const list = reactionsBy.get(r.post_id) ?? [];
    let entry = list.find((x) => x.key === r.reaction);
    if (!entry) {
      entry = { key: r.reaction, by: [], mine: false };
      list.push(entry);
    }
    entry.by.push(nameOf(r.user_id));
    if (r.user_id === me) entry.mine = true;
    reactionsBy.set(r.post_id, list);
  }
  for (const list of reactionsBy.values()) list.sort((a, b) => JOURNAL_REACTION_KEYS.indexOf(a.key) - JOURNAL_REACTION_KEYS.indexOf(b.key));

  const repliesBy = new Map<string, JournalReply[]>();
  for (const r of replies) {
    if (!postIds.has(r.post_id)) continue;
    const tr = translated.get(tkey("reply", r.id));
    repliesBy.set(r.post_id, [
      ...(repliesBy.get(r.post_id) ?? []),
      {
        id: r.id,
        author: nameOf(r.author_id),
        author_id: r.author_id,
        family: r.role !== "traveler",
        body: r.body,
        lang: (r.lang as Lang | null) ?? null,
        ...(tr ? { translated: tr } : {}),
        created_at: r.created_at,
        mine: r.author_id === me,
        removable: traveler || r.author_id === me,
      },
    ]);
  }
  return {
    seen,
    reactions: (id: string) => reactionsBy.get(id) ?? [],
    replies: (id: string) => repliesBy.get(id) ?? [],
    /** The post's words and its captions, by language. */
    translated(id: string, photoIds: string[]) {
      const out: Partial<Record<Lang, { body?: string; captions?: Record<string, string> }>> = {};
      for (const lang of LANGS) {
        const body = translated.get(tkey("post", id))?.[lang];
        const captions = Object.fromEntries(photoIds.flatMap((p) => (translated.get(tkey("caption", p))?.[lang] ? [[p, translated.get(tkey("caption", p))![lang]!]] : [])));
        if (body || Object.keys(captions).length) out[lang] = { ...(body ? { body } : {}), ...(Object.keys(captions).length ? { captions } : {}) };
      }
      return Object.keys(out).length ? out : undefined;
    },
  };
}

async function seenFor(c: Ctx): Promise<JournalSeen> {
  const row = await tripData().prepare("SELECT feed_at,activity_at FROM journal_seen WHERE user_id=?").bind(c.get("userId")).first<{ feed_at: string | null; activity_at: string | null }>();
  return { feed: row?.feed_at ?? null, activity: row?.activity_at ?? null };
}

/** Posts a reader can see in the feed: family only those not travelers-only; never an empty post still waiting for its photos. */
const VISIBLE = (family: boolean, alias = "p") =>
  `(${alias}.body<>'' OR EXISTS (SELECT 1 FROM journal_photos ph WHERE ph.post_id=${alias}.id AND ph.status='ready'))${family ? ` AND ${alias}.travelers_only=0` : ""}`;
export const visibleInFeed = VISIBLE;

export function registerJournalSocialRoutes(app: App) {
  // ----- reactions: one of each per person per post; PUT adds, DELETE takes it back (both idempotent) -----
  const react = (on: boolean) => async (c: Ctx) => {
    const key = reactionKey.safeParse(c.req.param("key"));
    if (!key.success) return err(c, 400, "Unknown reaction");
    const post = await visiblePost(c, c.req.param("id") ?? "");
    if (!post) return err(c, 404, "Not found");
    const limited = await overLimit(c);
    if (limited) return limited;
    const me = c.get("userId");
    const change = on
      ? tripData().prepare("INSERT OR IGNORE INTO journal_reactions (post_id,user_id,name,reaction,created_at) VALUES (?,?,?,?,?)").bind(post.id, me, "", key.data, now())
      : tripData().prepare("DELETE FROM journal_reactions WHERE post_id=? AND user_id=? AND reaction=?").bind(post.id, me, key.data);
    return (await commit(c, [change], { status: 200, body: { ok: true, key: key.data, on } })).response;
  };
  app.put("/journal/:id/reactions/:key", react(true));
  app.delete("/journal/:id/reactions/:key", operation(), react(false));

  // ----- replies -----
  app.post("/journal/:id/replies", operation(), async (c) => {
    const post = await visiblePost(c, c.req.param("id"));
    if (!post) return err(c, 404, "Not found");
    const [body, bad] = await parse(c, newReply);
    if (bad) return bad;
    const limited = await overLimit(c);
    if (limited) return limited;
    const me = c.get("userId");
    // Control characters are never part of a reply; line breaks are.
    const text = body.body.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]+/g, " ").trim();
    if (!text) return err(c, 400, "Write something first");
    const reply = { id: body.id, post_id: post.id, author: c.get("user"), author_id: me, role: c.get("role"), body: text, lang: body.lang ?? null, created_at: now() };
    const out: JournalReply = { id: reply.id, author: reply.author, author_id: reply.author_id, family: reply.role !== "traveler", body: reply.body, lang: reply.lang, created_at: reply.created_at, mine: true, removable: true };
    const insert = tripData().prepare("INSERT OR IGNORE INTO journal_replies (id,post_id,author,author_id,role,body,lang,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(reply.id, reply.post_id, "", reply.author_id, reply.role, reply.body, reply.lang, reply.created_at);
    const done = await commitIfChanged(c, [insert], { status: 201, body: out });
    if (done.kind === "unchanged") {
      // A resend of this person's own reply is fine; someone else's id (or another post's) is not.
      const existing = await tripData().prepare("SELECT post_id,author_id FROM journal_replies WHERE id=?").bind(reply.id).first<{ post_id: string; author_id: string }>();
      if (existing && (existing.author_id !== me || existing.post_id !== post.id)) return err(c, 409, "That reply id is already in use");
      return c.json(out, 201);
    }
    if (done.kind === "stored") c.executionCtx.waitUntil(translateJournalText(c.env, "reply", reply.id, reply.body, reply.lang));
    return done.response;
  });

  app.delete("/journal/:id/replies/:reply", operation(), async (c) => {
    const post = await visiblePost(c, c.req.param("id"));
    if (!post) return err(c, 404, "Not found");
    const row = await tripData().prepare("SELECT author_id FROM journal_replies WHERE id=? AND post_id=?").bind(c.req.param("reply"), post.id).first<{ author_id: string }>();
    // Already gone: the delete has happened.
    if (!row) return c.json({ ok: true });
    if (row.author_id !== c.get("userId") && !isTraveler(c)) return err(c, 403, "You can only delete your own reply");
    const gone = [
      tripData().prepare("DELETE FROM journal_translations WHERE source_kind='reply' AND source_id=?").bind(c.req.param("reply")),
      tripData().prepare("DELETE FROM journal_replies WHERE id=? AND post_id=?").bind(c.req.param("reply"), post.id),
    ];
    return (await commit(c, gone, { status: 200, body: { ok: true } })).response;
  });

  // ----- last seen, and what's new since -----
  app.put("/journal/seen", async (c) => {
    const [body, bad] = await parse(c, seenBody);
    if (bad) return bad;
    const at = now();
    // Only ever forward, and never past now (a phone with a wrong clock can't hide tomorrow's posts).
    const clamp = (v: string | undefined) => (v ? (v > at ? at : v) : null);
    await tripData().prepare(
      `INSERT INTO journal_seen (user_id,feed_at,activity_at,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET
         feed_at=CASE WHEN excluded.feed_at IS NOT NULL AND (journal_seen.feed_at IS NULL OR excluded.feed_at>journal_seen.feed_at) THEN excluded.feed_at ELSE journal_seen.feed_at END,
         activity_at=CASE WHEN excluded.activity_at IS NOT NULL AND (journal_seen.activity_at IS NULL OR excluded.activity_at>journal_seen.activity_at) THEN excluded.activity_at ELSE journal_seen.activity_at END,
         updated_at=excluded.updated_at`,
    )
      .bind(c.get("userId"), clamp(body.feed), clamp(body.activity), at)
      .run();
    return c.json(await seenFor(c));
  });

  app.get("/journal/activity", async (c) => {
    const seen = await seenFor(c);
    const me = c.get("userId");
    const family = !isTraveler(c);
    const count = async (sql: string, ...binds: unknown[]) => (await tripData().prepare(sql).bind(...binds).first<{ n: number }>())?.n ?? 0;
    // Someone who has never looked has nothing "new": everything is simply there.
    const out: JournalActivity = {
      seen,
      new_posts: seen.feed ? await count(`SELECT COUNT(*) AS n FROM journal_posts p WHERE p.created_at>? AND p.author_id<>? AND ${VISIBLE(family)}`, seen.feed, me) : 0,
      reactions: seen.activity
        ? await count(`SELECT COUNT(*) AS n FROM journal_reactions r JOIN journal_posts p ON p.id=r.post_id WHERE r.created_at>? AND r.user_id<>?${family ? " AND p.travelers_only=0" : ""}`, seen.activity, me)
        : 0,
      replies: seen.activity
        ? await count(`SELECT COUNT(*) AS n FROM journal_replies r JOIN journal_posts p ON p.id=r.post_id WHERE r.created_at>? AND r.author_id<>?${family ? " AND p.travelers_only=0" : ""}`, seen.activity, me)
        : 0,
    };
    return c.json(out);
  });
}
