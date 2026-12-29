-- 2026-12-01: the journal becomes a conversation (post-trip review B4, F1, F3, F4; worker/journal-social.ts).
-- Family members can react to and reply on the posts they can see; posts, captions and replies are translated
-- once into the other language; each person's "last seen" follows them across devices.

-- A post can be photos only, and the words' language is kept for translation.
ALTER TABLE journal_posts ADD COLUMN lang TEXT;

-- Shared entries: who added each photo (by sign-in email, for remove rights). Older photos are the author's.
ALTER TABLE journal_photos ADD COLUMN added_by_email TEXT;
UPDATE journal_photos SET added_by_email = (SELECT author_email FROM journal_posts WHERE journal_posts.id = journal_photos.post_id) WHERE added_by_email IS NULL;
CREATE INDEX journal_photos_adder ON journal_photos (post_id, added_by_email);

-- One of each reaction per person per post. `name` is the display name at the time.
CREATE TABLE journal_reactions (
  post_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  reaction TEXT NOT NULL,              -- heart | laugh | wow | clap (src/shared/api.ts JOURNAL_REACTIONS)
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, email, reaction)
);
CREATE INDEX journal_reactions_created ON journal_reactions (created_at);

-- Short plain-text replies. The id is made on the phone, so a resend lands once.
CREATE TABLE journal_replies (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  author TEXT NOT NULL,
  author_email TEXT NOT NULL,
  role TEXT NOT NULL,                  -- traveler | family
  body TEXT NOT NULL,
  lang TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX journal_replies_post ON journal_replies (post_id, created_at);
CREATE INDEX journal_replies_created ON journal_replies (created_at);

-- Machine translations of journal words, one row per thing and language. `status`: ready (text is the
-- translation), same (already in that language), pending/failed (retried by the cron up to a few times),
-- refused (the model kept changing a fact: never retried). A row whose source_hash no longer matches is stale.
CREATE TABLE journal_translations (
  source_kind TEXT NOT NULL,           -- post | caption | reply
  source_id TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  text TEXT,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source_kind, source_id, target_lang)
);
CREATE INDEX journal_translations_retry ON journal_translations (status, updated_at);

-- Per person: the newest post and the newest reaction/reply they've seen (ISO timestamps).
CREATE TABLE journal_seen (
  email TEXT PRIMARY KEY,
  feed_at TEXT,
  activity_at TEXT,
  updated_at TEXT NOT NULL
);
