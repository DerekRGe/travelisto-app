-- 2026-12-06 (roadmap Q.7, finding N8): one feedback report, one GitHub issue (docs/evidence/Q.7/README.md). Shared database; only adds
-- columns, each NULL, so every report already here keeps its values and a Worker from before this file keeps working.
-- `claim_owner`, `claim_until`: who is delivering this report now (a random id per attempt) and until when (a minute). The claim is
--   one conditional UPDATE, so an immediate send and a retry, or two retries, cannot both hold it. The result write and the release
--   are `... WHERE id=? AND claim_owner=?`. A claim that runs out (a Worker that stopped) is simply taken again.
-- `attempt_at`: when a create request to GitHub was last begun and did not end in a refusal. NULL: no issue can exist for this report.
--   Set: an issue may exist that this table does not know of (a timeout after GitHub took it, or a Worker that stopped); the next attempt
--   looks for the issue carrying the report's marker, adopts it, and makes a new one only if there is none and the attempt is old enough.
-- A Worker from before this file ignores all three (it names its own columns) and creates without a claim, as it did.
ALTER TABLE feedback ADD COLUMN claim_owner TEXT;
ALTER TABLE feedback ADD COLUMN claim_until TEXT;
ALTER TABLE feedback ADD COLUMN attempt_at TEXT;
