-- 2026-12-14: an event added to a day (the Add sheet's "Event on a day", src/components/capture/EventForm.tsx) can carry
-- the address a traveler typed ("Where"). Triage finds it and makes it a place with a pin that the stop refers to
-- (.claude/skills/trip-triage/references/days.md). Only an `add` takes it; old rows have none.
ALTER TABLE stop_edits ADD COLUMN address TEXT;
