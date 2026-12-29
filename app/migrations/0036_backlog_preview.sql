-- 2026-12-01: a pasted link gets a preview (title, description, picture address, site) that the composer shows and
-- the idea keeps. worker/link-preview.ts fetches it server-side and caches the answer here for a day.
ALTER TABLE backlog ADD COLUMN preview_title TEXT;
ALTER TABLE backlog ADD COLUMN preview_description TEXT;
ALTER TABLE backlog ADD COLUMN preview_image TEXT;
ALTER TABLE backlog ADD COLUMN preview_site TEXT;

CREATE TABLE link_previews (
  url TEXT PRIMARY KEY,                -- the address that was pasted (https only)
  ok INTEGER NOT NULL,                 -- 0 = nothing readable (kept briefly so a bad link isn't fetched again at once)
  title TEXT,
  description TEXT,
  image TEXT,
  site TEXT,
  fetched_at INTEGER NOT NULL          -- ms since epoch
);
