-- 2026-12-04 (roadmap H.8): a revision for every plan row, and a fence for writes that must not land on a plan that moved.
--
-- `revision`: a number that only goes up, from ONE counter for the whole trip (`plan_revision`), so a row that is deleted and added again,
-- or a draft that is replaced whole, never gets back a number a writer saw before. Every write of a row's content takes the next number
-- (worker/plan/write.ts, worker/plan/store.ts); a change of order alone does not. A write may send the revision it read (`base_revision`)
-- beside the `updated_at` stamp it already sends (`base`): two writes in one millisecond share a stamp, never a revision. Rows written
-- before this migration have 0 until their next write.
ALTER TABLE plan_items ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_prep_tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_prep_tips ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_days ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_pages ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_changesets ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_budget_rows ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_images ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_aliases ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_retired_facts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plan_notes ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- The counter: one row, made by the first write that needs it.
CREATE TABLE plan_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  n INTEGER NOT NULL
);

-- A fence: the first statement of a batch writes a row here whose `held` is a condition (the draft has not moved; the publish still
-- holds its lease), and the last statement deletes it. A condition that is false breaks the CHECK, so the whole batch is refused and
-- nothing of it is stored. The table is empty between batches.
CREATE TABLE plan_fence (
  id TEXT PRIMARY KEY,
  held INTEGER NOT NULL CONSTRAINT plan_fence_held CHECK (held = 1)
);
