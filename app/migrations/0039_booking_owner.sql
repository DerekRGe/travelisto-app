-- 2026-12: every to-book item can have an owner ("I'll book this"). One row per item for the whole group;
-- deleting the row means nobody has claimed it. Flights stay per-traveler (each person books their own).
CREATE TABLE item_owners (
  item_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,                 -- the traveler's name
  set_by TEXT NOT NULL,                -- who made the change (a claim, or handing it over)
  set_at TEXT NOT NULL
);

-- The item a forwarded email became a booking for, so the Emails tab can link to it.
ALTER TABLE inbound_emails ADD COLUMN target_id TEXT;
