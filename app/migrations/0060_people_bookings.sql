-- 2026-12-04 (roadmap 2.2): people are account ids. Bookings, their audit rows and refunds, who is booking each to-book item,
-- forwarded emails and the files that came with them. Same pattern as 0055: the columns that hold a person are renamed to say so and
-- hold an account id (`ghost:<name>` for a name that matched nobody); the conversion of the rows already here is
-- worker/trip-db/people.ts (group "bookings").
--
-- `booking_reports.traveler_ids` was free text ("Blair, Casey", "all"). It becomes a JSON array of ids, and the literal "all" stays in
-- the array as the sentinel for "everyone the item is for" (`["all"]`). NULL still means "names nobody".
-- `booking_events.before` (the row as it was, JSON) and `detail` (free text) are audit snapshots that nothing reads back: rows written
-- before this migration keep the names they had, rows written after carry ids.
ALTER TABLE booking_reports RENAME COLUMN user TO user_id;
ALTER TABLE booking_reports RENAME COLUMN updated_by TO updated_by_id;
ALTER TABLE booking_reports RENAME COLUMN paid_by TO paid_by_id;
ALTER TABLE booking_reports RENAME COLUMN travelers TO traveler_ids;
ALTER TABLE booking_events RENAME COLUMN by_user TO by_user_id;
ALTER TABLE booking_refunds RENAME COLUMN user TO user_id;
ALTER TABLE booking_refunds RENAME COLUMN updated_by TO updated_by_id;
ALTER TABLE item_owners RENAME COLUMN owner TO owner_id;
ALTER TABLE item_owners RENAME COLUMN set_by TO set_by_id;
ALTER TABLE inbound_emails RENAME COLUMN user TO user_id;
ALTER TABLE inbound_email_ingests RENAME COLUMN user TO user_id;
ALTER TABLE attachments RENAME COLUMN user TO user_id;
