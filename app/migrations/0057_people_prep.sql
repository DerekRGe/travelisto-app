-- 2026-12-04 (roadmap 2.2): people are account ids. Checklist ticks, prep, check-ins, stop edits, orders and Went/Skipped marks,
-- the evening wrap-up and "seen" markers. Columns are renamed to say what they hold; the conversion of existing rows is
-- worker/trip-db/people.ts (see 0055).
ALTER TABLE checklist RENAME COLUMN user TO user_id;
ALTER TABLE prep_overrides RENAME COLUMN user TO user_id;
ALTER TABLE prep_overrides RENAME COLUMN set_by TO set_by_id;
ALTER TABLE prep_custom RENAME COLUMN created_by TO created_by_id;
ALTER TABLE checkins RENAME COLUMN user TO user_id;
ALTER TABLE checkins RENAME COLUMN travelers TO traveler_ids;
ALTER TABLE stop_edits RENAME COLUMN set_by TO set_by_id;
ALTER TABLE stop_edits RENAME COLUMN reverted_by TO reverted_by_id;
ALTER TABLE stop_orders RENAME COLUMN set_by TO set_by_id;
ALTER TABLE stop_outcomes RENAME COLUMN set_by TO set_by_id;
ALTER TABLE wrap_up_days RENAME COLUMN email TO user_id;
ALTER TABLE user_seen RENAME COLUMN email TO user_id;
