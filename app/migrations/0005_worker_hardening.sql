-- 2026-10-01: bounded mutation rate limiting and durable cleanup for R2/D1 partial failures.

CREATE TABLE api_rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

-- Removing attachment metadata makes a ticket inaccessible immediately. If the corresponding R2
-- deletion fails, this queue retains the object key so the scheduled worker can finish cleanup.
CREATE TABLE pending_r2_deletions (
  r2_key TEXT PRIMARY KEY,
  attachment_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_error TEXT
);
