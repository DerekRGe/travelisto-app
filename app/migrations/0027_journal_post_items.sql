-- 2026-11-13: a journal post can be about several plan items (dinner, then an acrobatic show). One row per item,
-- in the order the author linked them. The names are kept with the post, as in 0021, so it still reads right if
-- the item leaves the plan or is one family don't receive. journal_posts.item_* keep the first item, for older
-- app versions.
CREATE TABLE journal_post_items (
  post_id TEXT NOT NULL REFERENCES journal_posts(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  item_kind TEXT NOT NULL,
  item_name TEXT NOT NULL,
  item_name_local TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, item_id)
);
CREATE INDEX journal_post_items_item ON journal_post_items (item_id);

-- Every post that already links an item keeps it, as its first and only item.
INSERT OR IGNORE INTO journal_post_items (post_id, item_id, item_kind, item_name, item_name_local, position)
SELECT id, item_id, item_kind, item_name, item_name_local, 0 FROM journal_posts
WHERE item_id IS NOT NULL AND item_kind IS NOT NULL AND item_name IS NOT NULL;
