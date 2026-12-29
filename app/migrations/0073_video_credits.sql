-- 2026-12-04: what the video services cost each trip (roadmap 5.10). Their credits are shared by every trip (one account each, in the
-- routine's environment); each spend is recorded in the trip it was for. `backlog_id` is the idea the video came from, when there is one.
CREATE TABLE video_credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  service TEXT NOT NULL CHECK (service IN ('scrapecreators', 'supadata')),
  credits INTEGER NOT NULL CHECK (credits > 0),
  run_id TEXT,
  backlog_id TEXT
);
