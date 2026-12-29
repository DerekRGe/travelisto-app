-- 2026-12-04 (roadmap 2.2): people are account ids. Journal posts, photos, reactions, replies, "last seen" and the queue of posts to
-- announce. The sign-in address column becomes the person's id column; the name column beside it (author, added_by, name) is no
-- longer written: the name is read from the roster, so a rename shows on every post. The conversion of rows already here
-- (address or name -> id, and an unmatched person keeps the name they had as a placeholder) is worker/trip-db/people.ts; it then
-- blanks the old name columns. A later migration drops them once every trip has been converted.
ALTER TABLE journal_posts RENAME COLUMN author_email TO author_id;
ALTER TABLE journal_photos RENAME COLUMN added_by_email TO added_by_id;
ALTER TABLE journal_reactions RENAME COLUMN email TO user_id;
ALTER TABLE journal_replies RENAME COLUMN author_email TO author_id;
ALTER TABLE journal_seen RENAME COLUMN email TO user_id;
ALTER TABLE notify_journal_pending RENAME COLUMN author TO author_id;
