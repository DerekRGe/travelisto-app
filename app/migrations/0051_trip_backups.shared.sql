-- 2026-12-04 (roadmap 1.7): when each trip's database was last backed up to R2 (worker/backup.ts). Additive: three nullable columns
-- on the trips index. last_backup_at is when the last successful backup (or "unchanged since" check) finished; last_backup_mark is
-- the point-in-time bookmark it saw, so an unchanged database is not backed up again; backup_attempt_at is the last try, so a trip
-- that keeps failing is retried hourly and never starves the others.
ALTER TABLE trips ADD COLUMN last_backup_at TEXT;
ALTER TABLE trips ADD COLUMN last_backup_mark TEXT;
ALTER TABLE trips ADD COLUMN backup_attempt_at TEXT;
