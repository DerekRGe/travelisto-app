-- 2026-10-12 (remediation M1): bookings can be corrected, cancelled or replaced without losing
-- history, and a retried "I booked this" can't make a second booking. Additive only (DEPLOY.md):
-- every existing row, and every row older code inserts, is 'active'.
ALTER TABLE booking_reports ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'superseded'));
ALTER TABLE booking_reports ADD COLUMN supersedes TEXT;   -- id of the booking this one replaced
ALTER TABLE booking_reports ADD COLUMN status_note TEXT;  -- why it was cancelled or replaced
ALTER TABLE booking_reports ADD COLUMN updated_at TEXT;   -- last edit, cancel or replace
ALTER TABLE booking_reports ADD COLUMN updated_by TEXT;   -- traveler name
ALTER TABLE booking_reports ADD COLUMN version INTEGER NOT NULL DEFAULT 0; -- +1 on every edit, cancel or replace (the optimistic-lock version)
ALTER TABLE booking_reports ADD COLUMN client_key TEXT;   -- the app's idempotency key for a create
ALTER TABLE booking_reports ADD COLUMN client_hash TEXT;  -- SHA-256 of the create's details: same key, other details = 409
CREATE UNIQUE INDEX booking_reports_client_key ON booking_reports (user, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX booking_reports_status ON booking_reports (status);

-- Every edit, cancel and replace, with the row as it was before (JSON), so nothing is lost.
CREATE TABLE booking_events (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  action TEXT NOT NULL,                -- edited | cancelled | superseded
  by_user TEXT NOT NULL,
  before TEXT NOT NULL,                -- the booking row before the change (JSON)
  detail TEXT,                         -- e.g. the replacing booking's id, or the reason
  at TEXT NOT NULL
);
CREATE INDEX booking_events_booking ON booking_events (booking_id, at);
