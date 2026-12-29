-- 2026-10-01: daily exchange rates, and the rate locked onto each money record when it's saved.

-- One row per calendar day. CNY per 1 unit (1 AUD = ¥aud). rate_date is the ECB business day used.
CREATE TABLE fx_rates (
  date TEXT PRIMARY KEY,
  rate_date TEXT NOT NULL,
  aud REAL NOT NULL,
  usd REAL NOT NULL,
  cad REAL NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

-- fx: the FxLock JSON. amount_local / cost_local: the amount in CNY at that rate.
-- charged_*: what the card actually charged in another currency (optional; overrides that currency's rate).
ALTER TABLE expenses ADD COLUMN fx TEXT;
ALTER TABLE expenses ADD COLUMN amount_local REAL;
ALTER TABLE expenses ADD COLUMN charged_amount REAL;
ALTER TABLE expenses ADD COLUMN charged_currency TEXT;

ALTER TABLE booking_reports ADD COLUMN paid_on TEXT;
ALTER TABLE booking_reports ADD COLUMN fx TEXT;
ALTER TABLE booking_reports ADD COLUMN cost_local REAL;
ALTER TABLE booking_reports ADD COLUMN charged_amount REAL;
ALTER TABLE booking_reports ADD COLUMN charged_currency TEXT;

ALTER TABLE price_quotes ADD COLUMN fx TEXT;
