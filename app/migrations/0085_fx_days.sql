-- 2026-12-05 (roadmap D.3): a day's exchange rates for any of the trip's currencies, not three fixed columns. A trip database's own
-- table (the shared database gets an empty copy, as with every trip file). `rates` is a JSON object of ISO code -> trip currency per
-- 1 unit ({"XAB": 4.65}); a currency the rate source does not publish is absent. Only adds: fx_rates stays as it was, so a Worker
-- from before this file still reads its own rows (it stops getting new ones, and fetches them again itself).
CREATE TABLE IF NOT EXISTS fx_days (
  date TEXT PRIMARY KEY,
  rate_date TEXT NOT NULL,
  rates TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

-- Every day already stored, with the three currencies those rows held (the currencies every trip offered before D.3).
INSERT OR IGNORE INTO fx_days (date, rate_date, rates, source, fetched_at)
  SELECT date, rate_date, json_object('AUD', aud, 'USD', usd, 'CAD', cad), source, fetched_at FROM fx_rates;
