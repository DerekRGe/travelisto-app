-- Unequal splits: who owes what part of a spend, as JSON {"Alex": 20, "Blair": 15.5}, in the spend's own
-- currency, adding up to its amount (within a cent). NULL: shared equally by everyone in `split` (every
-- row from before this). `split` stays filled either way (the people with a share), for older clients and exports.
ALTER TABLE expenses ADD COLUMN shares TEXT;
