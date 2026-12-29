-- 2026-12-04 (roadmap H.6, audit A3 and A10; docs/development/architecture.md §6, "Operations"): a receipt is now written in the same batch as the
-- change it answers for (worker/idempotency.ts), and keeps the request's fingerprint: method, path, the sorted query, the content type,
-- the action time and the body. `req_hash` (method, path and body) is still written beside it, so a Worker rolled back to before this
-- reads the receipts it knows. NULL on receipts written before; those are compared by `req_hash`. Only adds a column.
ALTER TABLE write_receipts ADD COLUMN fingerprint TEXT;
