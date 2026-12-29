-- 2026-10-01: tickets and booking files (PDFs, QR codes, wallet passes) in the private R2 bucket
-- `trip-engine-files`. Rows here are metadata; the file is at r2_key. Served only through the worker,
-- to travelers (see ROLES in src/shared/api.ts). Unlike an email's text, files are kept: they're the tickets.
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,                 -- at-xxxxxx
  target_id TEXT,                      -- the booked item (hotel, leg, experience...); NULL until triage links it
  email_id TEXT,                       -- inbound_emails.id when it came from a forwarded email
  user TEXT NOT NULL,                  -- who uploaded or forwarded it
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX attachments_target ON attachments(target_id);
CREATE INDEX attachments_email ON attachments(email_id);
