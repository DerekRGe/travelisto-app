-- 2026-12-04 (roadmap 2.2): the follower record holds account ids, and an address or a name only for someone who has no account yet.
--
-- A follower is on the list BEFORE they have an account (a traveler adds them, another approves, then an invitation is emailed and
-- they accept it), so the record legitimately holds the address they will sign in with and the name they will get: INVITATION DATA, in
-- columns named `invitee_*`, kept only until they accept. The invitation itself (shared database) cannot be the owner of that: a
-- request still waiting for approval has no invitation, and an approved person's invitation is replaced by each new "send it again".
-- Once the person has joined, `user_id` points at their account, the invitee_* columns are NULL, and the roster owns their name and address
-- (worker/family.ts settles a record the first time it sees the account; a rename is the roster's).
--
--   family_members: the person (`user_id` once they have an account), who added them (`added_by_id`) and who approved them
--     (`approved_by_id`) as account ids. `invitee_lang` is the language they chose before having an account (it was a `ghost:<address>`
--     row in user_prefs): it moves to their preferences when they join.
--   family_events: the audit rows keep who did it (`by_user_id`) and who it was done to (`subject_id` once there is an account,
--     the invitee_* columns for someone who never had one).
--
-- The tables are rebuilt (SQLite cannot make a NOT NULL column nullable): the old name columns are copied in, converted to ids by
-- worker/trip-db/people.ts (group "family"), and blanked. `added_by_name` and `approved_by_name` exist only so an adder that matches nobody keeps the name
-- they had as a placeholder; a later migration drops them.
CREATE TABLE family_members_v2 (
  id TEXT PRIMARY KEY,
  user_id TEXT,                         -- the account, once they have accepted the invitation
  invitee_email TEXT UNIQUE,            -- lower-case sign-in address: only until they accept
  invitee_name TEXT,                    -- the display name they will get: only until they accept
  invitee_lang TEXT,                    -- the language chosen for their first sign-in: only until they accept
  status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
  added_by_id TEXT NOT NULL,            -- an account id (or ghost:<name>)
  added_by_name TEXT,                   -- legacy, blanked by the conversion
  approved_by_id TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- The adder was recorded by name and by address: the address finds the member, the name is what a placeholder keeps.
INSERT INTO family_members_v2 (id, user_id, invitee_email, invitee_name, invitee_lang, status, added_by_id, added_by_name, approved_by_id, approved_at, created_at, updated_at)
  SELECT id, NULL, email, name, NULL, status, added_by_email, added_by, approved_by, approved_at, created_at, updated_at FROM family_members;
DROP TABLE family_members;
ALTER TABLE family_members_v2 RENAME TO family_members;
CREATE INDEX family_members_added_by ON family_members (added_by_id);
CREATE INDEX family_members_user ON family_members (user_id);

CREATE TABLE family_events_v2 (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  subject_id TEXT,                      -- the account the event was about, once they have one
  invitee_email TEXT,                   -- for someone with no account (yet): the address
  invitee_name TEXT,
  action TEXT NOT NULL,                 -- added | approved | declined | edited | removed
  by_user_id TEXT NOT NULL,             -- an account id (or ghost:<name>)
  detail TEXT,
  at TEXT NOT NULL
);
INSERT INTO family_events_v2 (id, member_id, subject_id, invitee_email, invitee_name, action, by_user_id, detail, at)
  SELECT id, member_id, NULL, email, name, action, by_user, detail, at FROM family_events;
DROP TABLE family_events;
ALTER TABLE family_events_v2 RENAME TO family_events;
CREATE INDEX family_events_at ON family_events (at);
