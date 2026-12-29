-- 2026-12-04 (roadmap 2.2): people are account ids. Ideas, votes, comments and approvals.
-- The person columns are renamed (`user` -> `user_id`, `created_by` -> `created_by_id`) and will hold an account id, not a display name.
-- The conversion of rows already here (name -> id) needs the trip's roster, which is in the shared database, so it is not SQL: the
-- Worker hands the roster to the trip database the first time the trip is opened after this file (worker/trip-db/people.ts), and
-- until then every statement waits. A trip with no rows in these tables converts itself at once.
ALTER TABLE backlog RENAME COLUMN created_by TO created_by_id;
ALTER TABLE votes RENAME COLUMN user TO user_id;
ALTER TABLE comments RENAME COLUMN user TO user_id;
ALTER TABLE approvals RENAME COLUMN user TO user_id;
