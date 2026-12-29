-- 2026-12-07 (roadmap 5.13): a trip's own icon. Shared database only; adds one column, NULL for every trip, so every trip keeps the
-- seal tile it has today and a Worker from before this file keeps working (it names its own columns).
-- `icon`: which stored image is the trip's icon, as JSON `{ "id", "source", "at", "by" }` (src/shared/trip-icon.ts). The images
--   themselves are in the trip's own files, under icon/<id>/ (worker/trip-icon.ts). NULL: the seal tile drawn from the trip's look.
ALTER TABLE trips ADD COLUMN icon TEXT;
