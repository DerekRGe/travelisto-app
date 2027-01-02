-- 2027-01-02: a `rename` also carries a new kind or address, so it says whether the name stayed as it was for the person who saved it. The day's
-- history could only guess: the plan's own name is gone once the change is in the plan, and is another word in another language.
-- NULL: a rename stored before this, or any other change.
ALTER TABLE stop_edits ADD COLUMN same_name INTEGER CHECK (same_name IS NULL OR same_name IN (0,1));
