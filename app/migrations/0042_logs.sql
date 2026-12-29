-- Durable operational logs (docs/logging.md, worker/log.ts). Cloudflare Workers Logs keep every line for a
-- few days only; this keeps what later analysis needs: warn/error lines (90 days) and a daily roll-up of
-- every line by event, outcome, route pattern, role and status class (400 days). The cron's purge step
-- enforces both. Nothing here holds an email, a name, free text, an amount or an IP: the same envelope
-- as the console line, with `actor` a pseudonymous HMAC prefix.

CREATE TABLE IF NOT EXISTS log_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  day TEXT NOT NULL,
  level TEXT NOT NULL,
  service TEXT NOT NULL,
  event TEXT NOT NULL,
  outcome TEXT,
  request_id TEXT,
  trace TEXT,
  route TEXT,
  method TEXT,
  status INTEGER,
  duration_ms INTEGER,
  role TEXT,
  actor TEXT,
  version TEXT,
  phase TEXT,
  fields TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS log_lines_day ON log_lines (day);
CREATE INDEX IF NOT EXISTS log_lines_ts ON log_lines (ts);
CREATE INDEX IF NOT EXISTS log_lines_request ON log_lines (request_id);

CREATE TABLE IF NOT EXISTS log_rollup (
  day TEXT NOT NULL,
  service TEXT NOT NULL,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '',
  step TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  status_class TEXT NOT NULL DEFAULT '',
  n INTEGER NOT NULL DEFAULT 0,
  dur_n INTEGER NOT NULL DEFAULT 0,
  dur_sum INTEGER NOT NULL DEFAULT 0,
  dur_max INTEGER NOT NULL DEFAULT 0,
  b0 INTEGER NOT NULL DEFAULT 0,
  b1 INTEGER NOT NULL DEFAULT 0,
  b2 INTEGER NOT NULL DEFAULT 0,
  b3 INTEGER NOT NULL DEFAULT 0,
  b4 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, service, event, outcome, route, step, role, status_class)
);
