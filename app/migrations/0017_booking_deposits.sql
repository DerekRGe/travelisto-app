-- A booking's cost is cash paid. An explicit deposit may have a known total or an unknown balance.
-- Existing bookings remain fully paid because is_deposit defaults to false.
ALTER TABLE booking_reports ADD COLUMN is_deposit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE booking_reports ADD COLUMN total_cost REAL;
