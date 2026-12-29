-- A hand-added Explore option (a Quick Add line of plan_changes) is shown to the trip's travelers at once, marked "details coming".
-- `details_at` is when the routine said it had filled the row in: NULL while the details are still coming. One owner for that fact.
ALTER TABLE plan_changes ADD COLUMN details_at TEXT;
-- The row's newest change line when the routine said so. On a row a publish already holds, the mark stays until a publish has carried
-- every line up to this one: until then people are still shown the row as it was published, without the details.
ALTER TABLE plan_changes ADD COLUMN details_change INTEGER;
-- Options added and published before this column existed carry no mark only where the routine is known to have handled them under the
-- old rules: it published the version that holds the option itself (it published what it had filled in), or it edited the row afterwards.
-- An option a person published before any run saw it stays pending, and so does a discarded line (version 0, which nothing reads).
UPDATE plan_changes SET details_at = at
  WHERE quick_add = 1 AND tbl = 'plan_items' AND action = 'add' AND details_at IS NULL AND version > 0
    AND (EXISTS (SELECT 1 FROM plan_versions v WHERE v.version = plan_changes.version AND v.published_by_id = 'triage')
      OR EXISTS (SELECT 1 FROM plan_changes e WHERE e.tbl = 'plan_items' AND e.row_id = plan_changes.row_id AND e.id > plan_changes.id AND e.by_id = 'triage'));
