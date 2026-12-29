-- 2026-12-08 (issue #76): who a to-book item is meant to cover, saved by a traveler before it is booked ("only Blair and Casey
-- are going to the show"). One row per item for the whole group; no row means the default: everyone the item is for (a transport
-- leg's own travelers, else everyone on the trip). Who a booking actually covers stays on the booking (booking_reports.traveler_ids).
-- `traveler_ids` is a JSON array of account ids of travelers on this trip, checked against the roster by worker/booking-parties.ts;
-- `set_by_id` is an account id. Never a name.
CREATE TABLE booking_parties (
  item_id TEXT PRIMARY KEY,
  traveler_ids TEXT NOT NULL,
  set_by_id TEXT NOT NULL,
  set_at TEXT NOT NULL
);
