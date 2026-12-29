-- 2026-12-14 (roadmap 5.20): who an idea's question is for. `sharer` is the traveler who added the idea (the default); `group` is every traveler.
-- Set when triage acks an idea `question`; "Ask everyone" turns `sharer` into `group`. NULL (an idea asked before this column, or not a question) reads as `group`,
-- which is how those questions already behaved.
ALTER TABLE backlog ADD COLUMN question_for TEXT;
