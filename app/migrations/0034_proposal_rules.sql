-- Proposal rules (src/shared/proposals.ts, post-trip review C2): a proposal passes 48 hours after it's published
-- unless someone asks for changes, at once when all three approve, and one about a trip day closes at the end of
-- that day. One row per change set, written by the worker's cron (worker/proposals.ts):
--   first_seen_at  when the worker first saw it deployed: the published instant when content has no `published`
--   outcome        passed-by-all | passed-by-time | expired, recorded once when it closes and never changed
--   choice         a group decision's winning option
--   closed_at      when it closed by the rules; recorded_at when the cron wrote it
--   answers        the answers it closed with (JSON), so the outcome can be audited after answers change
--   applied_at     when triage applied it to the plan (passed) or archived it (expired)
CREATE TABLE IF NOT EXISTS proposal_outcomes (
  changeset_id TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('passed-by-all','passed-by-time','expired')),
  choice TEXT,
  closed_at TEXT,
  recorded_at TEXT,
  answers TEXT,
  applied_at TEXT
);
CREATE INDEX IF NOT EXISTS proposal_outcomes_pending ON proposal_outcomes (outcome, applied_at);
