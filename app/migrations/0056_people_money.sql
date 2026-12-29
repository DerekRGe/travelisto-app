-- 2026-12-04 (roadmap 2.2): people are account ids. Spend, price quotes and hidden spend prompts.
-- Columns that hold a person are renamed to say so, and hold an account id (a list of ids, or a map keyed by id): the conversion of
-- the rows already here is worker/trip-db/people.ts (see 0055).
ALTER TABLE expenses RENAME COLUMN paid_by TO paid_by_id;
ALTER TABLE expenses RENAME COLUMN created_by TO created_by_id;
ALTER TABLE expenses RENAME COLUMN split TO split_ids;
ALTER TABLE expenses RENAME COLUMN shares TO shares_by_id;
ALTER TABLE expense_tombstones RENAME COLUMN deleted_by TO deleted_by_id;
ALTER TABLE expense_receipts RENAME COLUMN account_email TO user_id;
ALTER TABLE expense_receipts RENAME COLUMN added_by TO added_by_id;
ALTER TABLE price_quotes RENAME COLUMN user TO user_id;
ALTER TABLE spend_prompt_dismissals RENAME COLUMN user TO user_id;
