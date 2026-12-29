-- 2026-12-09: a task added in the app can be for named travelers only, not for everyone on the trip (worker/prep.ts).
-- `audience_ids` is a JSON array of account ids, as `documents.audience_ids` is (migration 0092). NULL means what `who` says
-- (`group`: everyone, `me`: whoever added it). Only a `group` task names people: each of them ticks their own, and the other
-- travelers still see the task, marked as not theirs. An id of someone who has left the trip stays in the list and counts for nobody.
ALTER TABLE prep_custom ADD COLUMN audience_ids TEXT;
