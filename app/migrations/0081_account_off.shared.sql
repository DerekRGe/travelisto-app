-- 2026-12-05 (roadmap U.5b): accounts a platform admin turned off. Shared database; only adds a table.
-- A row here means the account cannot sign in (no code is sent and no session is made for it) and its sessions were ended when the
-- row was written. Everything else about the account stays as it was, by account id: memberships, grants, what it wrote. Deleting
-- the row turns it on again. The last platform admin and a trip's last owner cannot be turned off (worker/accounts.ts).
CREATE TABLE IF NOT EXISTS account_disabled (
  user_id TEXT PRIMARY KEY,
  disabled_at TEXT NOT NULL,
  disabled_by TEXT NOT NULL
);
