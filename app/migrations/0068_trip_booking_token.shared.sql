-- 2026-12-04: each trip's booking email address (roadmap 4.3, worker/booking-address.ts). The address is
-- `<base>+<token>@<booking domain>`; the token is random, made the first time the address is needed, and replaced when a trip
-- owner asks. Null until then. Unique, so one indexed read says which trip a message is for; no two trips share an address.
ALTER TABLE trips ADD COLUMN booking_token TEXT;
CREATE UNIQUE INDEX trips_booking_token ON trips (booking_token) WHERE booking_token IS NOT NULL;
