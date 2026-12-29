-- Group decisions (a change set with `options`): each traveler picks one option. decision = 'choose'
-- and choice = the option id. Plain approvals leave it NULL.
ALTER TABLE approvals ADD COLUMN choice TEXT;
