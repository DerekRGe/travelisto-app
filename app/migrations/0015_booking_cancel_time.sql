-- 2026-10-12 (remediation M10): a free-cancellation cutoff keeps its time and time zone when the
-- booking states them ("before 18:00 on 2026-11-14", Northgate time). cancel_by stays the local date,
-- and is the whole deadline when no time is known (shown as date only). Additive only.
ALTER TABLE booking_reports ADD COLUMN cancel_at TEXT;  -- ISO instant (UTC) of the exact cutoff
ALTER TABLE booking_reports ADD COLUMN cancel_tz TEXT;  -- IANA zone it was given in, e.g. Asia/Singapore
