-- 2026-12-04: every write an agent run makes, with its run id (roadmap 5.0). The trip's own database: the audit trail git history
-- used to be. `route` is the address written to (it names plan rows by id, never text a person typed); `status` is the answer's.
CREATE TABLE run_writes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  at TEXT NOT NULL,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status INTEGER NOT NULL
);
CREATE INDEX run_writes_run ON run_writes (run_id, id);
