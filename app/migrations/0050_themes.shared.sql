-- 2026-12-04: the theme gallery (roadmap 1.4). A theme is a look and nothing else: eight colours per mode, two fonts,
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

INSERT INTO themes (id, name, theme, created_at, updated_at) VALUES ('teal-contours', 'Teal and contour lines', '{"light":{"paper":"#f2f5f2","surface":"#ffffff","ink":"#13201c","muted":"#566760","line":"#dbe3de","accent":"#0b6a78","positive":"#2e6a3b","highlight":"#77580f"},"dark":{"paper":"#0c1316","surface":"#16212a","ink":"#e4ece9","muted":"#8a9a95","line":"#1f2b31","accent":"#4cb5c4","positive":"#7cc48b","highlight":"#d6b45f"},"headingFont":"fraunces","bodyFont":"inter","backdrop":"contours","hero":"ridge","overrides":{"light":{"card-edge":"#cdd8d2","sunken":"#e6ece8","ink-2":"#3a4a45","line-strong":"#c2cec7","control-edge":"#7a8a83","accent-strong":"#08535e","accent-soft":"#d8ecef","accent-fill-hover":"#08535e","positive-soft":"#dcebdc","highlight-soft":"#f2e7c4","fin-booked":"#24572f","fin-quoted":"#4f8c5a","fin-est":"#b0d1b2"},"dark":{"card-edge":"#2c3b44","sunken":"#091013","ink-2":"#b3c1bc","line-strong":"#33434b","control-edge":"#6f8a92","accent-strong":"#7fd3de","accent-soft":"#123139","accent-text":"#7fd3de","accent-fill-hover":"#7fd3de","positive-soft":"#16301e","highlight-soft":"#30291a","on-accent":"#04191d","fin-booked":"#9fd8a9","fin-quoted":"#5a9a66","fin-est":"#2b4a31"}}}', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
INSERT INTO themes (id, name, theme, created_at, updated_at) VALUES ('vermilion-lattice', 'Vermilion and lattice', '{"light":{"paper":"#f7f3ea","surface":"#ffffff","ink":"#1d1b17","muted":"#655e51","line":"#e4ddcf","accent":"#c8372d","positive":"#2a7061","highlight":"#785d1c"},"dark":{"paper":"#141311","surface":"#24211d","ink":"#ede6d8","muted":"#9a9282","line":"#433e37","accent":"#d94a3e","positive":"#62b8a1","highlight":"#d4b062"},"headingFont":"newsreader","bodyFont":"inter","backdrop":"lattice","hero":"cloud","overrides":{"light":{"card-edge":"#d8cfbc","sunken":"#efe9dc","ink-2":"#4b463e","line-strong":"#cfc6b3","control-edge":"#8c8270","accent-soft":"#f6e2db","accent-text":"#b83329","accent-fill-hover":"#ab2c23","positive":"#2a7061","positive-soft":"#dcece5","positive-fill":"#2a7061","highlight-soft":"#f1e7cb","on-accent":"#fffaf2","tone-red":"#b4473b","tone-gold":"#9a7428","tone-clay":"#a8613a","tone-plum":"#865078","tone-blue":"#3f6896","tone-teal":"#3f7d86","tone-sand":"#84775f","tone-ink":"#4b463e","fin-booked":"#1f5a4e","fin-quoted":"#4b8f80","fin-est":"#a9cec1"},"dark":{"card-edge":"#4a443c","sunken":"#0f0e0c","ink-2":"#c0b7a6","line-strong":"#5c554b","control-edge":"#7f7869","accent-soft":"#3a1f1b","accent-text":"#ef6e61","accent-fill":"#c8372d","accent-fill-hover":"#ab2c23","positive-soft":"#16302a","positive-fill":"#2f7a6a","highlight-soft":"#33291a","highlight-fill":"#785d1c","on-accent":"#fffaf2","tone-red":"#e08377","tone-plum":"#c58db6","tone-blue":"#82a7d6","tone-teal":"#7bb7bf","tone-sand":"#b9ab90","tone-ink":"#c0b7a6","fin-booked":"#94dcc6","fin-quoted":"#4a9886","fin-est":"#2c5249"}}}', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z');
