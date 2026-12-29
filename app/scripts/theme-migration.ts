/**
 * Writes migrations/0050_themes.shared.sql from the gallery in src/shared/theme-presets.ts (which owns the presets):
 *
 *   npx tsx scripts/theme-migration.ts
 *
 * As a module, `galleryInsertSql()` is the INSERT block; worker/themes.test.ts fails if the migration's copy drifts.
 * Never edit an applied migration to change a preset: add a new migration (an UPDATE) instead. Rewriting this file is
 * only for the unreleased state of 0050.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GALLERY } from "../src/shared/theme-presets";
import { parseTheme } from "../src/shared/theme";

export const MIGRATION = join(import.meta.dirname, "..", "migrations", "0050_themes.shared.sql");
const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
const AT = "2026-12-04T00:00:00.000Z";

export function galleryInsertSql(): string {
  return GALLERY.map((g) => {
    parseTheme(g.theme); // a preset that does not pass the schema is never written
    return `INSERT INTO themes (id, name, theme, created_at, updated_at) VALUES (${quote(g.id)}, ${quote(g.name)}, ${quote(JSON.stringify(g.theme))}, ${quote(AT)}, ${quote(AT)});\n`;
  }).join("");
}

export const HEADER = `-- 2026-12-04: the theme gallery (roadmap 1.4). A theme is a look and nothing else: eight colours per mode, two fonts,
-- a backdrop, a hero drawing and an optional seal (src/shared/theme.ts). It names no trip, place or person.
-- Every theme joins this gallery; a trip is given a COPY of one (trips.theme below), so changing a gallery entry
-- never changes a live trip, and a trip's own adjustments never change the gallery.
-- The two first entries are generated from src/shared/theme-presets.ts by scripts/theme-migration.ts.
CREATE TABLE themes (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  theme      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- The trip's own theme: a JSON snapshot (validated on write and on read by worker/trips.ts; NULL = the neutral
-- default), and the gallery entry it was started from (informational: nothing reads it back to render).
ALTER TABLE trips ADD COLUMN theme TEXT;
ALTER TABLE trips ADD COLUMN theme_id TEXT;

`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(MIGRATION, HEADER + galleryInsertSql());
  console.log("migrations/0050_themes.shared.sql written.");
}
