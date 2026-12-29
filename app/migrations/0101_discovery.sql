-- 2026-12-10: what the routine found on the trip's own sites to search (the profile's `sources`, src/shared/trip-sources.ts), and what it
-- has already read there (worker/discovery.ts). The sites themselves are the profile's; an option's facts are its plan row's. These
-- tables hold only what neither has: that a row was found by the routine on a source, when, and which pages were read.
--
--   discovery_runs    one row per run that reported: when, the agent run's id (the row's own id when the operator's token reported),
--                     and how many pages it read and options it added. The notification about new options is one per row here.
--   discovery_items   one row per option the routine added from a source: the plan item's id (its kind as stored in plan_items), the
--                     source it came from (the address in the profile's list then), the page it was found on, and when. This is what
--                     marks an option as "found by the routine from a source", apart from one a person added by hand.
--   discovery_pages   the routine's memory: every page it has read on a source, so the next run does not read it again. An address
--                     only: nothing a page says is kept.
CREATE TABLE discovery_runs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  looked INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE discovery_items (
  item_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('restaurant', 'experience', 'shop', 'hotel')),
  source_url TEXT NOT NULL,
  page_url TEXT NOT NULL,
  found_at TEXT NOT NULL
);
CREATE INDEX discovery_items_found ON discovery_items (found_at);

CREATE TABLE discovery_pages (
  url TEXT PRIMARY KEY,
  source_url TEXT NOT NULL,
  first_at TEXT NOT NULL,
  looked_at TEXT NOT NULL
);
CREATE INDEX discovery_pages_looked ON discovery_pages (looked_at);
