-- Per-person settings that follow the person across devices (travelers and family).
-- lang: the app's language, 'en' or 'es-MX'. No row = not chosen yet (the app follows the browser).
CREATE TABLE user_prefs (
  email TEXT PRIMARY KEY,              -- lower-case sign-in email
  lang TEXT NOT NULL CHECK (lang IN ('en', 'es-MX')),
  updated_at TEXT NOT NULL
);
