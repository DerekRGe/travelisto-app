-- 2026-11-13: Prepare tasks the group can mark "Not needed" or "No deadline", and tasks added in the app.
-- Reversible, so no vote: a row is set or cleared by any traveler (worker/prep.ts).
CREATE TABLE prep_overrides (
  task_id TEXT NOT NULL,               -- a data/prep-tasks.csv id (or an alias) or a prep_custom id
  scope TEXT NOT NULL CHECK (scope IN ('group','me')),
  user TEXT NOT NULL DEFAULT '',       -- '' for a group row; the traveler for a 'me' row
  state TEXT NOT NULL CHECK (state IN ('skip','undated')),
  set_by TEXT NOT NULL,                -- who set it
  set_at TEXT NOT NULL,
  PRIMARY KEY (task_id, scope, user)   -- one group row per task, one per traveler per task
);

-- Tasks added in the app. Triage copies group ones into data/prep-tasks.csv, with this id in `aliases`
-- so the ticks and overrides carry over; the app then hides the copy here.
CREATE TABLE prep_custom (
  id TEXT PRIMARY KEY,                 -- pc-xxxxxxxx
  topic TEXT NOT NULL,
  title TEXT NOT NULL,
  due TEXT,                            -- YYYY-MM-DD, optional
  who TEXT NOT NULL CHECK (who IN ('group','me')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed'))
);
CREATE INDEX prep_custom_status ON prep_custom (status, created_at);
