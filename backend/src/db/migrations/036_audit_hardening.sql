-- 036_audit_hardening.sql — security & multi-tenant audit hardening:
-- 1. Scoped tokens (sandbox git-push-only tokens cannot access /api/v1/*) and
--    per-user PAT display identifiers (prevents cross-user PK collisions).
-- 2. Partial unique index on verified deploy_domains (stops unverified domain
--    squatting) + cf_created_by_nixre flag (never delete adopted DNS records).
-- 3. Commit status source tracking (prevents external POST /statuses from
--    overwriting Actions-owned CI statuses).

ALTER TABLE tokens ADD COLUMN IF NOT EXISTS scope TEXT;
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS display_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tokens_user_display_id
  ON tokens (user_uid, display_id)
  WHERE display_id IS NOT NULL;

ALTER TABLE deploy_domains ADD COLUMN IF NOT EXISTS cf_created_by_nixre BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE deploy_domains DROP CONSTRAINT IF EXISTS deploy_domains_domain_key;
CREATE UNIQUE INDEX IF NOT EXISTS deploy_domains_verified_unique
  ON deploy_domains (domain)
  WHERE verified = TRUE;
CREATE UNIQUE INDEX IF NOT EXISTS deploy_domains_service_domain_unique
  ON deploy_domains (service_id, domain);

ALTER TABLE commit_statuses ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'external';
