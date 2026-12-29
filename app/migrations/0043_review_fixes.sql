-- 2026-12-02, fixes from the post-trip code review (additive only).
-- R10a: a reused idempotency key is replayed only for the same request. The hash of method, route and body
-- (worker/idempotency.ts); NULL on receipts written before this migration, which are compared by method and path only.
ALTER TABLE write_receipts ADD COLUMN req_hash TEXT;
-- R10b: a journal batch whose send failed stays queued for a few more tries (worker/notify-triggers.ts).
ALTER TABLE notify_journal_pending ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
