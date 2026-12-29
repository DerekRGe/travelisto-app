-- 2026-11-10: forwarded emails. One row per message, so a redelivery resumes instead of starting over.
-- inbound_emails only gets a row once the message is finished, so triage never reads a half-stored one.
CREATE TABLE inbound_email_ingests (
  dedupe_key TEXT PRIMARY KEY,         -- sha-256 of sender, Message-ID, subject, date, text and attachments
  email_id TEXT NOT NULL,              -- the inbound_emails id it becomes (derived from the key)
  user TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT,                           -- NULL once complete
  attachments TEXT,                    -- JSON: every attachment name, as stored on inbound_emails
  expected_files TEXT NOT NULL DEFAULT '[]', -- JSON: the file names being kept
  status TEXT NOT NULL,                -- 'ingesting' or 'complete'
  started_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX inbound_email_ingests_status ON inbound_email_ingests (status, started_at);

-- An object written ahead of its metadata is queued for deletion first, and is not touched before this time.
ALTER TABLE pending_r2_deletions ADD COLUMN not_before TEXT;
