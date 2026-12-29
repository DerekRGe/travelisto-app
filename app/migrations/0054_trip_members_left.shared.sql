-- 2026-12-04 (roadmap 2.2): a member who leaves a trip is not deleted, so the trip's data still has a name to show for them.
-- Trip data refers to a person by their account id (user_id); the name shown is read from this row. A removed member keeps the row
-- with `left_at` set: they no longer belong to the trip (every access check, roster and count reads `left_at IS NULL`), and their
-- history keeps rendering under the name they had. Inviting them again clears it, whatever display name the new invitation carries.
-- The (trip_id, display_name) uniqueness still covers them, so no one else can take a name that appears in someone's history.
ALTER TABLE trip_members ADD COLUMN left_at TEXT;
