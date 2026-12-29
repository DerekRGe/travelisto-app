-- 2026-12-04 (roadmap 2.2): people are account ids. Notification switches, devices, zones, the log and the held-back queue; saved
-- language; write receipts; usage and change events. The sign-in address stays in the shared database: a notification is sent to the
-- address of the member the id belongs to. Conversion of existing rows: worker/trip-db/people.ts (see 0055).
ALTER TABLE push_subscriptions RENAME COLUMN email TO user_id;
ALTER TABLE notify_prefs RENAME COLUMN email TO user_id;
ALTER TABLE notify_log RENAME COLUMN email TO user_id;
ALTER TABLE notify_pending RENAME COLUMN email TO user_id;
ALTER TABLE notify_zone RENAME COLUMN email TO user_id;
ALTER TABLE user_prefs RENAME COLUMN email TO user_id;
ALTER TABLE write_receipts RENAME COLUMN email TO user_id;
ALTER TABLE usage_events RENAME COLUMN user TO user_id;
ALTER TABLE change_events RENAME COLUMN user TO user_id;
