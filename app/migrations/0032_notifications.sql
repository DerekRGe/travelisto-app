-- 2026-12: opt-in notifications (docs/post-trip-implementation-plan.md, D1). Web Push first, email as a fallback
-- (worker/notify.ts). Everything is per signed-in email, so travelers and family members alike. Additive only.

-- One row per browser/phone that said yes to push. The endpoint is the push service's address for that device.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,           -- https URL at the browser's push service
  email TEXT NOT NULL,                 -- lower-case sign-in email of the person who subscribed
  p256dh TEXT NOT NULL,                -- the browser's public key (base64url, RFC 8291)
  auth TEXT NOT NULL,                  -- the browser's auth secret (base64url, RFC 8291)
  label TEXT,                          -- short device label from the user agent ("iPhone", "Mac · Chrome")
  created_at TEXT NOT NULL,
  last_ok_at TEXT,                     -- last time the push service accepted a message
  failed_at TEXT,                      -- last failure that wasn't "gone" (gone = the row is deleted)
  fail_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX push_subscriptions_email ON push_subscriptions (email);

-- Per person, per kind. kind 'all' is the master switch. No rows = never opted in (nothing is sent).
-- channel: 'auto' = push, else email when push isn't working; 'push' = push only; 'email' = email only.
CREATE TABLE notify_prefs (
  email TEXT NOT NULL,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  channel TEXT NOT NULL DEFAULT 'auto' CHECK (channel IN ('auto', 'push', 'email')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email, kind)
);

-- What was sent to whom: one row per (event dedupe key, recipient), so a retried trigger never notifies twice.
-- status: 'sending' while claimed, then 'sent' (channel says how) or 'failed' (a later call may try again).
CREATE TABLE notify_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe TEXT NOT NULL,
  email TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  status TEXT NOT NULL,
  channel TEXT,                        -- 'push' or 'email' once sent
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE (dedupe, email)
);
CREATE INDEX notify_log_recent ON notify_log (created_at DESC);
