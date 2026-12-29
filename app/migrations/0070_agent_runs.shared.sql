-- 2026-12-04: the agent's way in (roadmap 5.0, docs/phase-5-scope.md section 2). Shared database only.
-- `agent_runs`: one row per run the routine claims for ONE trip (POST /api/agent/runs on the portal host). The run token is random,
-- stored only as its SHA-256 (hex), and is good for that trip alone until it expires or its run is released.
-- `platform_meta`: the engine's own small state that belongs to no trip (when the routine was last fired, and how often in a row).
CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX agent_runs_trip ON agent_runs (trip_id, created_at);
CREATE TABLE platform_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
