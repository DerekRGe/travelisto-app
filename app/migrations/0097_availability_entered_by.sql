-- 2026-12-09 (issue 73, decided 2026-12-09): a trip owner may enter unavailable hours for another traveler on the roster.
--
--   availability.entered_by_id the account id of whoever added the block, when that is not the person whose hours they are (an
--                             owner entering them for someone). NULL: the person added them themselves, as every block before
--                             this migration was. An account id, never a name (worker/availability.ts).
ALTER TABLE availability ADD COLUMN entered_by_id TEXT;
