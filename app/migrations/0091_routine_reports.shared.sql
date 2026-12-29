-- 2026-12-07: routine reports. A run that finds something wrong with the engine or its skills that every trip would hit files it with
-- `npm run agent -- report` (POST /api/agent/runs/:run/reports on the portal host); it is kept here first and then made into a GitHub
-- issue by the same delivery as feedback (worker/github-issues.ts). Shared database; only adds.
-- `run_id`, `trip_id`: the run that filed it and that run's trip (an opaque id): the issue names both and nothing else about the trip.
-- `title`, `body`: the run's own words. Never logged; quoted when they become the issue.
-- The delivery columns mean what they mean in `feedback` (migrations 0079 and 0089): `issue_number` empty until the issue exists,
-- `issue_tries`/`issue_next_at` the retry, `claim_owner`/`claim_until` the one attempt that holds it, `attempt_at` a create that may
-- have reached GitHub (the next attempt looks for the issue by its marker before it makes one).
-- One run, one report per title: the same title again is the same report (a command run twice), and a run may file only a few.
CREATE TABLE IF NOT EXISTS routine_reports (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  trip_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  issue_number INTEGER,
  issue_tries INTEGER NOT NULL DEFAULT 0,
  issue_next_at TEXT,
  claim_owner TEXT,
  claim_until TEXT,
  attempt_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS routine_reports_run_title ON routine_reports (run_id, title);
CREATE INDEX IF NOT EXISTS routine_reports_unsent ON routine_reports (issue_next_at) WHERE issue_number IS NULL;
