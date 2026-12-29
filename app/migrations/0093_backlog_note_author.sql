-- 2026-12-08 (roadmap 5.16): who wrote an idea's closing note. `resolution_note` is written by the assistant when it acks an idea
-- (worker/triage.ts) and by the idea's creator or the trip's owner (worker/backlog.ts); until now the row did not say which.
-- `resolution_note_by_id` is `triage` for the assistant, else an account id, never a name. NULL on a note written before this column:
-- the app then says nothing about its author.
ALTER TABLE backlog ADD COLUMN resolution_note_by_id TEXT;
