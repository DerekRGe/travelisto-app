-- F03/F08 (2026-11-10): payments and refunds. Additive only. Nothing invents history: a booking keeps
-- its existing cost, and an existing cancelled booking has no refund row ("paid, no refund recorded").
-- payment_id links reports of one real payment, or separates ones that would otherwise look the same.
ALTER TABLE booking_reports ADD COLUMN payment_id TEXT;

CREATE TABLE booking_refunds (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'received')),
  amount REAL NOT NULL CHECK (amount > 0),   -- money back, in currency
  currency TEXT NOT NULL,
  amount_local REAL NOT NULL,                  -- at the booking's own locked rate, so a full refund nets to zero
  fee REAL,                                  -- what the provider kept, in currency. A record only: amount is already net of it
  refunded_on TEXT,
  note TEXT,
  client_key TEXT,                           -- the app's idempotency key for a create
  user TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  updated_by TEXT
);
CREATE INDEX booking_refunds_booking ON booking_refunds (booking_id);
CREATE UNIQUE INDEX booking_refunds_client_key ON booking_refunds (booking_id, client_key) WHERE client_key IS NOT NULL;
