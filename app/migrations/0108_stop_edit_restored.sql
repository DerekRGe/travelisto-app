-- 2026-12-31 (roadmap E.1): when an undone change to a day's stops was last put back. Undo and putting back count as someone working on
-- the day, so the timer leaves it alone for a day after either (worker/timer-stops.ts). NULL: never put back.
ALTER TABLE stop_edits ADD COLUMN restored_at TEXT;
