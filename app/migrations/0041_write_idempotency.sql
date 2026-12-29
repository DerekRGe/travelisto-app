-- 2026-12-01: the app's write queue (src/lib/write-queue.ts) retries a change until it gets an answer, so a POST or
-- DELETE that landed but whose answer was lost is sent again. worker/idempotency.ts keeps the first answer to each
-- idempotency key here and replays it, so the retry changes nothing (one comment, not two).
CREATE TABLE write_receipts (
  email TEXT NOT NULL,                 -- who sent it: a key only counts for its own account
  key TEXT NOT NULL,                   -- the x-idempotency-key header (the queued write's id)
  method TEXT NOT NULL,
  path TEXT NOT NULL,                  -- a key reused for another request is refused (409), never replayed
  status INTEGER NOT NULL,
  body TEXT NOT NULL,                  -- the JSON answer, replayed as is
  created_at TEXT NOT NULL,
  PRIMARY KEY (email, key)
);
CREATE INDEX write_receipts_created ON write_receipts (created_at);
