-- Durable Cloudflare Access revocation work (review finding M2). A person who lost family access stays
-- here until their Access sessions are really revoked, independent of the last-success metadata in
-- `meta`. Additive only: older code ignores this table.
CREATE TABLE access_revocations (
  email TEXT PRIMARY KEY,
  requested_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
