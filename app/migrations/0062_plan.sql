-- 2026-12-04 (roadmap 3.1): the trip's plan in its own database. Until now the plan was a folder of CSV and markdown files read at
-- build time; here every thing that folder holds has a table. A row keeps the SOURCE record as JSON in `data` (the text of the CSV
-- record, or the front matter of the markdown file), so the shared schemas in src/shared/schema.ts stay the one validator: they are
-- applied when the plan is built (src/shared/plan/build.ts) and by the write routes, not by this schema. The other columns exist for
-- ordering, lookup and uniqueness only.
--
-- `updated_by_id` is an account id, or the word `import` for the loader that copied a plan folder in. Nobody is named here.
-- `plan_versions` and `plan_changes` are made now and written by the publish step and the change log (roadmap 3.2 and 3.4).

-- The seven item collections (destinations, hotels, restaurants, shopping, experiences, transport, places) share one id namespace,
-- so they share one table, and the id is its primary key.
CREATE TABLE plan_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('destination', 'hotel', 'restaurant', 'shop', 'experience', 'transport', 'place')),
  status TEXT,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);
CREATE INDEX plan_items_kind ON plan_items (kind, position);

CREATE TABLE plan_prep_tasks (
  id TEXT PRIMARY KEY,
  status TEXT,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

CREATE TABLE plan_prep_tips (
  id TEXT PRIMARY KEY,
  status TEXT,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- One row per day file: `data` is the front matter (its stops included), `body` the markdown after it. The key is the date in the file's name.
CREATE TABLE plan_days (
  date TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- One row per published markdown file, keyed by its path. `updated` is the day the page last changed (it was the file's last git date).
CREATE TABLE plan_pages (
  path TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  body TEXT NOT NULL,
  updated TEXT,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- Change sets (proposals): `id` is the one in the front matter, `name` the file's name (which sets their order).
CREATE TABLE plan_changesets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- The budget's rows have no key of their own (a row may repeat), so they have a counter and their place in the file.
CREATE TABLE plan_budget_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- One photo row per item id (several ids may point at one file).
CREATE TABLE plan_images (
  item_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- Other names an item goes by (data/aliases.csv): one row per (item, alias).
CREATE TABLE plan_aliases (
  item_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL,
  PRIMARY KEY (item_id, alias)
);

-- Wording the plan no longer uses (data/retired-facts.csv), keyed by its pattern.
CREATE TABLE plan_retired_facts (
  pattern TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- Text files the plan carries that are not pages but that tools read (the translation glossary and overrides), keyed by path.
CREATE TABLE plan_notes (
  path TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);

-- Every publish: the four content files as built, so a published plan can be looked at and restored. Written by roadmap 3.2.
CREATE TABLE plan_versions (
  version INTEGER PRIMARY KEY,
  published_at TEXT NOT NULL,
  published_by_id TEXT NOT NULL,
  summary TEXT,
  counts TEXT,
  files TEXT NOT NULL
);

-- Every change to a plan table: the row before and after, and the version it was first published in. Written by roadmap 3.4.
CREATE TABLE plan_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  by_id TEXT NOT NULL,
  tbl TEXT NOT NULL,
  row_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add', 'change', 'remove')),
  before TEXT,
  after TEXT,
  version INTEGER
);
CREATE INDEX plan_changes_row ON plan_changes (tbl, row_id);
