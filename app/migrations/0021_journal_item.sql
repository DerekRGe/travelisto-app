-- What a journal post is about: a restaurant, hotel, sight or train in the plan. The name is kept with
-- the post, so it still reads right if the item leaves the plan or is one family don't receive.
ALTER TABLE journal_posts ADD COLUMN item_id TEXT;
ALTER TABLE journal_posts ADD COLUMN item_kind TEXT;
ALTER TABLE journal_posts ADD COLUMN item_name TEXT;
ALTER TABLE journal_posts ADD COLUMN item_name_local TEXT;
CREATE INDEX journal_posts_item ON journal_posts (item_id);
