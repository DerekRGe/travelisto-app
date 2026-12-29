-- People layer. The plan itself lives in git; this holds what the 3 travelers do in the app.
-- `user` columns store the traveler's display name (Alex | Blair | Casey), resolved from the Access email.

CREATE TABLE backlog (
  id TEXT PRIMARY KEY,                 -- bl-xxxxxx
  type TEXT NOT NULL,                  -- tiktok | idea | restaurant | hotel | experience | shopping | change | other
  title TEXT NOT NULL,
  url TEXT,
  body TEXT,
  city TEXT,                           -- city slug, optional
  date TEXT,                           -- ISO date, optional
  target_id TEXT,                      -- item the request is about, optional
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',  -- new | triaging | in-changeset | accepted | declined | done
  changeset_id TEXT,
  resolution_note TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX backlog_status ON backlog(status);

CREATE TABLE votes (
  target_id TEXT NOT NULL,             -- any item id (hotel, restaurant, experience, ...)
  user TEXT NOT NULL,
  value INTEGER NOT NULL,              -- 2 = first choice, 1 = up, -1 = down
  updated_at TEXT NOT NULL,
  PRIMARY KEY (target_id, user)
);

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL,             -- item id, day date, changeset id, backlog id, or page slug
  user TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comments_target ON comments(target_id);

CREATE TABLE approvals (
  changeset_id TEXT NOT NULL,
  user TEXT NOT NULL,
  decision TEXT NOT NULL,              -- approve | changes
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (changeset_id, user)
);

CREATE TABLE booking_reports (
  id TEXT PRIMARY KEY,
  target_id TEXT NOT NULL,             -- item id (transport leg, hotel, experience, restaurant)
  user TEXT NOT NULL,
  provider TEXT,
  confirmation_ref TEXT,
  cost REAL,
  currency TEXT,                       -- CNY | AUD | USD | CAD
  notes TEXT,
  created_at TEXT NOT NULL,
  synced_at TEXT                       -- set by /triage-backlog once copied into bookings/bookings.md
);

CREATE TABLE checklist (
  item_id TEXT NOT NULL,               -- task id from content (page-slug#hash)
  user TEXT NOT NULL,
  done INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (item_id, user)
);
