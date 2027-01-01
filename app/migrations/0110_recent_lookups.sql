-- 2027-01-01 (database audit): indexes for three questions asked all the time of tables that only grow. Only adds indexes.
--   plan_changes: what is not published yet (the draft's count, a publish, a reset). Partial: it holds the open changes alone.
--   notify_log:   how many notifications one person was sent in the last day, before each send.
--   run_writes:   rows past their keeping time, every tick (worker/events.ts).
CREATE INDEX IF NOT EXISTS plan_changes_unpublished ON plan_changes (id) WHERE version IS NULL;
CREATE INDEX IF NOT EXISTS notify_log_sent ON notify_log (user_id, status, sent_at);
CREATE INDEX IF NOT EXISTS run_writes_at ON run_writes (at);
