-- 2026-11-10: journal photos. A caption doubles as the alt text. `status` is 'pending' while the upload holds a
-- slot and 'ready' once the bytes are in R2; existing photos are already complete.
ALTER TABLE journal_photos ADD COLUMN caption TEXT;
ALTER TABLE journal_photos ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
CREATE INDEX journal_photos_pending ON journal_photos (status, created_at);
