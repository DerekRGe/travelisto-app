-- 2026-12-10: a traveler asks for another photo of a place (or for a first one), from the photo itself. The routine answers it on
-- its next run: a different photo, or "no better one found". It is a request about the plan's presentation, never part of the plan:
-- no proposal, no publish of its own (src/shared/photo-requests.ts, worker/photo-requests.ts).
--
--   photo_requests   one row per request. `item_id` is the plan item the photo belongs to. `file` is the photo that was showing when
--                    the person asked (its 12-hex name, plan_images.file), NULL when the item had none. `reason` is the short free
--                    text they typed ("wrong place"): personal, so it is never logged. `requested_by_id` is an account id.
--                    `status`: open, then replaced (the routine put `new_file` in its place), kept (it found no better one; `note`
--                    says so in one sentence) or cancelled (by its requester or an owner: `closed_by_id`; NULL when the routine closed it).
--                    Closed rows stay: they are the record of which photos were replaced, so a later run never brings one back.
CREATE TABLE photo_requests (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replaced', 'kept', 'cancelled')),
  file TEXT,
  reason TEXT NOT NULL DEFAULT '',
  requested_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by_id TEXT,
  new_file TEXT,
  note TEXT
);
-- One open request per item: a second person finds the first one's.
CREATE UNIQUE INDEX photo_requests_open ON photo_requests (item_id) WHERE status = 'open';
CREATE INDEX photo_requests_item ON photo_requests (item_id, created_at);
