-- 2026-12-05 (roadmap U.8): a trip's booking address is its address label plus 6 random characters (`<label>-<6>`), not 16 random
-- characters. Booking email is not switched on yet, so no address in use changes: any token a test deployment stored in the old
-- shape is emptied, and the Worker makes a new one in the new shape the first time the address is shown (worker/booking-address.ts).
UPDATE trips SET booking_token = NULL;
