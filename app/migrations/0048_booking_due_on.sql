-- 2026-12-03: when money still to pay on a booking falls due (src/shared/to-pay.ts), e.g. Booking.com charging the
-- card three days before the stay. NULL means the item's own day (a hotel's check-in), which is what every existing
-- row already means: no data is rewritten. Only kept while there is a balance (a deposit with a known total, or
-- pay later); cleared once it's paid.
ALTER TABLE booking_reports ADD COLUMN due_on TEXT;
