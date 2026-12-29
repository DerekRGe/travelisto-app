-- 2026-12-04: the shared place and photo catalogue (roadmap 3.5, docs/development/architecture.md §4). Shared database only, and it only adds.
-- Only PUBLIC facts live here: a place's names, where it is, what kind of place, how long a visit takes, its official link; and photos of
-- places, each with its permission record, stored once per file. Whether a trip shortlisted, chose or rejected a place, and its notes,
-- reasons, prices and dates, stay in the trip's own plan (plan_items), which points here with a `catalog_id` and nothing else.
-- Written by worker/catalogue.ts; validated by src/shared/catalogue.ts (and src/shared/schema.ts for the photo's permission record).
CREATE TABLE catalog_places (
  id            TEXT PRIMARY KEY,                -- cp-<10 hex>, made by the Worker
  kind          TEXT NOT NULL,                   -- CATALOGUE_KINDS
  name_en       TEXT NOT NULL,
  name_key      TEXT NOT NULL,                   -- name_en lower-cased, without accents or punctuation: what a search and the duplicate rule compare
  name_local    TEXT,
  address_local TEXT,
  lat           REAL NOT NULL,
  lng           REAL NOT NULL,
  locality      TEXT,
  country       TEXT,
  visit_minutes INTEGER,
  url           TEXT,
  created_at    TEXT NOT NULL,
  created_by_id TEXT NOT NULL,                   -- an account id, or the literal 'import' or 'triage'
  updated_at    TEXT NOT NULL,
  updated_by_id TEXT NOT NULL
);
CREATE INDEX idx_catalog_places_name ON catalog_places (name_key);
CREATE INDEX idx_catalog_places_geo ON catalog_places (lat, lng);

-- One row per photo file (the first 12 hex of the original's SHA-256, as data/images.csv's `file`), with the full permission record.
CREATE TABLE catalog_photos (
  file          TEXT PRIMARY KEY,
  kind          TEXT,                            -- photo | logo; NULL is a photo
  credit        TEXT,
  license       TEXT,
  source_url    TEXT,
  title         TEXT,
  creator       TEXT,
  license_url   TEXT,
  modifications TEXT,
  permission    TEXT NOT NULL,                   -- open-license | public-domain | permission-granted | unresolved
  evidence      TEXT,
  checked_on    TEXT,
  created_at    TEXT NOT NULL,
  created_by_id TEXT NOT NULL
);

CREATE TABLE catalog_place_photos (
  place_id TEXT NOT NULL,
  file     TEXT NOT NULL,
  position INTEGER NOT NULL,                     -- the first showable one is the place's picture
  PRIMARY KEY (place_id, file)
);
CREATE INDEX idx_catalog_place_photos_file ON catalog_place_photos (file);
