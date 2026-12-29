-- Bookings live only in D1 (docs/architecture-review.md, phase 1), so the cancellation terms that
-- used to sit in bookings/bookings.md move onto the booking itself. Additive only (DEPLOY.md).
ALTER TABLE booking_reports ADD COLUMN cancel_by TEXT;     -- ISO date: last day to cancel for free
ALTER TABLE booking_reports ADD COLUMN cancel_policy TEXT; -- e.g. "Free cancellation before 18:00 on 2026-11-14"
