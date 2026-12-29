-- 2026-11-14: "Did you pay for …?" prompts on Spend (src/lib/spend-prompts.ts, worker/spend-prompts.ts).
-- A spend can name the plan item it was for (a data row id such as sh-disney). Optional; older rows have none.
ALTER TABLE expenses ADD COLUMN item_id TEXT;

-- A traveler hiding the prompt for one item: someone else paid for them ('covered'), or they aren't
-- doing it ('skip'). One row per traveler per item; deleting the row brings the prompt back.
CREATE TABLE spend_prompt_dismissals (
  user TEXT NOT NULL,                  -- the traveler it's hidden for
  item_id TEXT NOT NULL,               -- a data row id
  reason TEXT NOT NULL CHECK (reason IN ('covered','skip')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (user, item_id)
);
