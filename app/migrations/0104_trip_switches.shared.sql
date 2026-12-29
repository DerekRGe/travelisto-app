-- 2026-12-16 (roadmap O.11): feature switches a platform admin turned on for one trip before their release. Shared database; only adds a table.
-- A switch is declared in code with the release it ships in (src/shared/switches.ts); a row here turns it on for that trip early, and
-- deleting the row turns it back off (until its release). A row for a switch that is no longer declared is ignored.
-- `turned_on_by`: the admin's account id, or 'admin-token' for the operator's command line. Never a name or an address.
CREATE TABLE IF NOT EXISTS trip_switches (
  trip_id TEXT NOT NULL REFERENCES trips (id) ON DELETE CASCADE, -- as trip_members (0053): no row outlives its trip
  name TEXT NOT NULL,
  turned_on_at TEXT NOT NULL,
  turned_on_by TEXT NOT NULL,
  PRIMARY KEY (trip_id, name)
);
