-- 2026-10-05: family members added from the app (docs/architecture-review.md, phase 4).
-- A traveler adds someone (pending); a different traveler approves them (active). Only active
-- members are in the trip's family Access group and can sign in. Removing deletes the row.

CREATE TABLE family_members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- lower-case sign-in email
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
  added_by TEXT NOT NULL,              -- traveler name
  added_by_email TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX family_members_added_by ON family_members (added_by_email);

-- Who did what, kept after a member is removed, so a misused account is easy to spot.
CREATE TABLE family_events (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  action TEXT NOT NULL,                -- added | approved | declined | edited | removed
  by_user TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
CREATE INDEX family_events_at ON family_events (at);
