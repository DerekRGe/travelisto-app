-- 2026-12-05 (roadmap U.2): the person's interface language, kept on the account. Shared database; only adds.
-- Chosen with the language buttons in the portal's header; the portal reads it when a page has no `?lang=`, and a trip uses it
-- for a person who has not chosen a language inside that trip (its own `user_prefs.lang` wins).
CREATE TABLE IF NOT EXISTS account_prefs (
  user_id TEXT PRIMARY KEY,
  lang TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
