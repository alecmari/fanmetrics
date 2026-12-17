-- 026_comments_post_ext_index.sql
--
-- SCALE-1: post-detail's comment load joins/dedups on (post_id,
-- external_comment_id) but only (post_id, captured_at) and (account_id,
-- captured_at) indexes existed, so the lookup fell back to a temp B-TREE on a
-- large comments table (218k+ rows). Add the composite index it needs.
--
-- ADDITIVE / IDEMPOTENT: CREATE INDEX IF NOT EXISTS, no data change.
CREATE INDEX IF NOT EXISTS idx_comments_post_ext_id
  ON comments (post_id, external_comment_id);
