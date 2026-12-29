-- Machine translations of the plan (scripts/translate-content.ts), so each paragraph is sent once.
-- hash: sha-256 of the English segment plus the prompt version. Safe to empty: it refills on deploys.
CREATE TABLE content_translations (
  hash TEXT NOT NULL,
  lang TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (hash, lang)
);
