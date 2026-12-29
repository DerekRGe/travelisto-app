-- 2026-12-04: who belongs to which trip, who has been invited, and what an account may do (roadmap 2.3, 2.4, 2.6).
-- Shared database only. A trip's database holds no list of people: this is the one place membership lives.
-- Dates are ISO text (UTC), like the other shared tables.

-- One row per person per trip. `display_name` is the name trip data stores for them (authors, votes, splits...);
-- it is matched to the trip's settings.travelers. A follower is today's "family" role.
CREATE TABLE trip_members (
  trip_id      TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'traveler', 'follower')),
  display_name TEXT NOT NULL COLLATE NOCASE,
  created_at   TEXT NOT NULL,
  added_by     TEXT,
  PRIMARY KEY (trip_id, user_id),
  UNIQUE (trip_id, display_name)
);
CREATE INDEX trip_members_user_idx ON trip_members (user_id);

-- An invitation to one trip, for one email address. Only the hash of the token is stored; the token itself is in the
-- link that was emailed. Pending = not accepted, not revoked, not expired.
CREATE TABLE invitations (
  id           TEXT PRIMARY KEY,
  trip_id      TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE,
  email        TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'traveler', 'follower')),
  display_name TEXT NOT NULL,
  invited_by   TEXT,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  accepted_at  TEXT,
  revoked_at   TEXT
);
CREATE INDEX invitations_email_idx ON invitations (email);
CREATE INDEX invitations_trip_idx ON invitations (trip_id);

-- What an account may do beyond its trips. A new kind of grant is a new value in the CHECK, not a new table.
CREATE TABLE account_grants (
  user_id    TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "grant"    TEXT NOT NULL CHECK ("grant" IN ('trips.create', 'platform.admin')),
  max_trips  INTEGER,
  granted_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, "grant")
);
