-- 2026-12-04: creating a trip from the portal (roadmap 4.1). Shared database only, and it only adds.
-- `status`: a trip is 'live' when its hostname answers, and 'pending_address' when the trip exists (owned, in the portal) but its
-- address has not been attached to the Worker yet; the owner retries from the portal. Every trip before this migration is live.
-- `created_by`: the account that made it through the setup form (NULL for a trip made by the command line or the importer): a retry
-- of the same address by the same account finds the trip it already made instead of making a second.
-- `address_note`: why the address is not attached yet, as a code (never text a person typed).
ALTER TABLE trips ADD COLUMN status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'pending_address'));
ALTER TABLE trips ADD COLUMN created_by TEXT;
ALTER TABLE trips ADD COLUMN address_note TEXT;
