-- People's own words translated on tap (docs/spanish-plan.md, phase 4): a comment or idea is translated
-- once per language, however many people tap "Traducir". Keyed by a hash of the text, so an edit re-translates.
CREATE TABLE translations (
  source_hash TEXT NOT NULL,
  target_lang TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_hash, target_lang)
);
