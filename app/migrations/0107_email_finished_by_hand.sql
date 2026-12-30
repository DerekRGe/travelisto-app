-- 2026-12-30 (roadmap G.11): a forwarded email a trip owner marked dealt with by hand (worker/booking-address.ts). A trip can turn its
-- assistant on and off, so the setting no longer says who closed an email. 1: by hand; NULL: not (still waiting, or acknowledged by a
-- run, which always stores `result`). Those already closed by hand are the ones closed with no result.
ALTER TABLE inbound_emails ADD COLUMN finished_by_hand INTEGER;
UPDATE inbound_emails SET finished_by_hand = 1 WHERE synced_at IS NOT NULL AND result IS NULL;
