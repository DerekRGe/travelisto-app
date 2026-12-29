-- Some things are booked one person at a time (each traveler buys their own flight), so a booking
-- can say who it covers. NULL = everyone the item is for (every booking made before this). Additive only.
ALTER TABLE booking_reports ADD COLUMN travelers TEXT; -- e.g. "Casey" or "Blair, Casey"
