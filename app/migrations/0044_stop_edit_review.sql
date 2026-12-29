-- 2026-12-02: edits that put a stop on a day after tomorrow are reviewed once by the triage routine
-- (SKILL.md step 3h): too far from the rest of the day, breaks its flow, or doesn't fit the free time -> a proposal
-- asking the group whether to keep it. The edit stays in the plan while that proposal is open.
ALTER TABLE stop_edits ADD COLUMN reviewed_at TEXT;        -- when triage looked at it (once)
ALTER TABLE stop_edits ADD COLUMN review_changeset TEXT;   -- the change set it opened, when it was unreasonable
