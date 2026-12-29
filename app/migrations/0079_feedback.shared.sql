-- 2026-12-05 (roadmap U.7): feedback about the app, kept here first and then made into a GitHub issue. Shared database; only adds.
-- `context` is the JSON the form showed the person (src/shared/feedback.ts): where they were, never a name, email or booking reference.
-- `issue_number` is empty until the issue exists; the 5-minute tick retries each row that has none (`issue_tries`, `issue_next_at`).
-- `created_at` is a UTC ISO time, and drives the per-person daily limit.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  trip_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  expected TEXT,
  context TEXT NOT NULL,
  created_at TEXT NOT NULL,
  issue_number INTEGER,
  issue_tries INTEGER NOT NULL DEFAULT 0,
  issue_next_at TEXT
);
CREATE INDEX IF NOT EXISTS feedback_account_day ON feedback (account_id, created_at);
CREATE INDEX IF NOT EXISTS feedback_unsent ON feedback (issue_next_at) WHERE issue_number IS NULL;
