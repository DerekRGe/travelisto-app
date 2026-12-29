-- 2026-12-04: who added a gallery look (roadmap 4.2). The two first looks are built in (created_by NULL) and can never be
-- replaced or removed from the app; a look a person saves from the theme picker records the account that saved it (an account id,
-- never an address or a name). The entry itself stays only a look: its colours, fonts, backdrop, drawing and seal letters.
ALTER TABLE themes ADD COLUMN created_by TEXT;
