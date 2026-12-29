-- 2026-12-03: who paid for a booking, when it wasn't the person who reported it (src/shared/payments.ts).
-- Alex booked the flights on Blair's card: one reported them, the other paid. `user` stays "who booked / reported it"
-- (display and permissions); `paid_by` is the traveler whose money it was. NULL means the reporter paid, so every
-- existing row keeps exactly its current meaning: no data is rewritten.
ALTER TABLE booking_reports ADD COLUMN paid_by TEXT;
