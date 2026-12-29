-- The travelers' private trip journal. Family members can read posts not marked travelers_only.
CREATE TABLE journal_posts (
  id TEXT PRIMARY KEY,
  author TEXT NOT NULL,
  author_email TEXT NOT NULL,
  trip_date TEXT NOT NULL,
  kind TEXT,
  body TEXT NOT NULL,
  travelers_only INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX journal_posts_recent ON journal_posts (created_at DESC);

CREATE TABLE journal_photos (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES journal_posts(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX journal_photos_post ON journal_photos (post_id, created_at);
