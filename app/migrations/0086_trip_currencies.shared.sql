-- 2026-12-05 (roadmap D.3): a trip's currencies are trip data (`money.currencies` in trips.settings), and so is the budget's target
-- per person (`money.target`). Until now the engine offered every trip the same three currencies and the trip's own, and measured
-- every budget against one target; this writes exactly that into each trip made before D.3, so each keeps showing what it showed.
-- Shared database only; it changes no column. A trip made afterwards gets its list from its creation form, and no target.
-- A Worker from before this file ignores the two new keys (the settings schema drops keys it does not know).
UPDATE trips
SET settings = json_set(
  settings,
  '$.money.currencies',
  CASE
    WHEN json_extract(settings, '$.money.localCurrency') IN ('AUD', 'USD', 'CAD') THEN json_array('AUD', 'USD', 'CAD')
    ELSE json_array('AUD', 'USD', 'CAD', json_extract(settings, '$.money.localCurrency'))
  END
)
WHERE json_valid(settings) AND json_extract(settings, '$.money.currencies') IS NULL;

UPDATE trips
SET settings = json_set(settings, '$.money.target', json_object('amount', 2100, 'currency', 'AUD'))
WHERE json_valid(settings) AND json_extract(settings, '$.money.target') IS NULL;
