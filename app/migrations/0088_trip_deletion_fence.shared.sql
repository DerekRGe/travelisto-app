-- 2026-12-06 (roadmap Q.2, findings N2, N6, N7): one fenced protocol for a trip's delete (docs/evidence/Q.2/protocol.md).
-- Shared database; only adds columns, each NULL or with a default, so every row already here keeps its values.
-- `generation`: which delete of this trip id the row is (1, then one more each time a purged row is begun again). Every write a
--   worker makes names it with `lease_owner`, so a worker from an earlier generation or an expired lease changes nothing.
-- `lease_owner`: a random id per lease taken; NULL when no one holds it. Progress, the export's selection and the release are
--   `UPDATE ... WHERE trip_id=? AND generation=? AND lease_owner=?`.
-- `export_prefix`: where this generation's export is written (archive/<id>/g<generation>/). NULL: a delete begun before this file,
--   whose export is at the old fixed keys under archive/<id>/.
-- `db_key`, `manifest_key`: the database export and the manifest this delete SELECTED. Each attempt writes its own object; only the
--   lease holder's commit names one here. NULL `db_key` on a delete begun before this file: archive/<id>/database.sql.gz.
-- `cancelled_at`: set when an export-stage delete was found void (its trip had been restored by a Worker from before this file). The
--   row is closed as `done` with its export due for removal at once, so a Worker from before this file treats it as finished too.
-- A Worker from before this file ignores every new column (it reads `SELECT *` and names only the old ones).
ALTER TABLE trip_deletions ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE trip_deletions ADD COLUMN lease_owner TEXT;
ALTER TABLE trip_deletions ADD COLUMN export_prefix TEXT;
ALTER TABLE trip_deletions ADD COLUMN db_key TEXT;
ALTER TABLE trip_deletions ADD COLUMN manifest_key TEXT;
ALTER TABLE trip_deletions ADD COLUMN cancelled_at TEXT;
