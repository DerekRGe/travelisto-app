-- A Quick Add insert may be published by triage. Old entries and ordinary edits require review.
ALTER TABLE plan_changes ADD COLUMN quick_add INTEGER NOT NULL DEFAULT 0 CHECK (quick_add IN (0, 1));
-- A claimed routine may publish its own work, leaving concurrent operator CLI edits for review.
ALTER TABLE plan_changes ADD COLUMN triage_run TEXT;
