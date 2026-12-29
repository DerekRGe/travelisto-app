-- A revision accepted for one account can never mutate an expense again.
-- Keep receipts after expense deletion, so old PUT/DELETE retries cannot undo later edits.
CREATE TABLE expense_receipts (
  account_email TEXT NOT NULL,
  revision TEXT NOT NULL,
  expense_id TEXT NOT NULL,
  method TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_email, revision)
);
