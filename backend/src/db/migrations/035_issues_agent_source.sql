-- 035_issues_agent_source.sql — let the assistant's issue tools tag what they
-- write. Rows keep the conversation owner as author; source = 'agent' only
-- marks that the assistant wrote it on their behalf.

ALTER TABLE issues DROP CONSTRAINT IF EXISTS issues_source_check;
ALTER TABLE issues ADD CONSTRAINT issues_source_check
  CHECK (source IN ('user','security-scan','agent'));

ALTER TABLE issue_comments DROP CONSTRAINT IF EXISTS issue_comments_source_check;
ALTER TABLE issue_comments ADD CONSTRAINT issue_comments_source_check
  CHECK (source IN ('user','security-scan','agent'));
