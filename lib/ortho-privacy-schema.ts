/**
 * Byte-identical runtime mirror of migrations/0167_ortho_privacy_permissions.sql.
 * Register ORTHO_PRIVACY_PERMISSIONS_MIGRATION in lib/db.ts via applyRuntimeMigrationFiles().
 */
import { checksumOf, type MigrationFile } from "./migration-files";

export const ORTHO_PRIVACY_PERMISSIONS_SQL = String.raw`-- 0167_ortho_privacy_permissions.sql
-- Orthodontic Granular Privacy & Permissions Engine (ported from Classic 0095):
-- 9-scope narrowing rules, bounded owner delegations, and append-only privacy audit log.

CREATE TABLE IF NOT EXISTS ortho_permission_rules (
  id TEXT PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('role', 'user')),
  subject_key TEXT NOT NULL,
  permission_key TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  scope_type TEXT NOT NULL DEFAULT 'global' CHECK (scope_type IN ('global', 'branch', 'doctor', 'patient', 'case', 'section', 'tab', 'field', 'operation')),
  scope_value TEXT,
  expires_at TIMESTAMPTZ,
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  granted_by_is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_ortho_perm_rules_subject
  ON ortho_permission_rules (subject_type, subject_key)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_ortho_perm_rules_perm
  ON ortho_permission_rules (permission_key)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS ortho_permission_delegations (
  id TEXT PRIMARY KEY,
  delegate_user_id TEXT NOT NULL,
  allowed_permission_keys_json TEXT NOT NULL DEFAULT '[]',
  allowed_branches_json TEXT NOT NULL DEFAULT '[]',
  allowed_doctors_json TEXT NOT NULL DEFAULT '[]',
  allowed_cases_json TEXT NOT NULL DEFAULT '[]',
  expires_at TIMESTAMPTZ,
  reason TEXT NOT NULL DEFAULT '',
  granted_by TEXT NOT NULL,
  created_by_is_owner BOOLEAN NOT NULL DEFAULT FALSE,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_ortho_perm_delegations_delegate
  ON ortho_permission_delegations (delegate_user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS ortho_permission_audit_logs (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  subject_type TEXT NOT NULL DEFAULT '',
  subject_key TEXT NOT NULL DEFAULT '',
  permission_key TEXT NOT NULL DEFAULT '',
  scope_type TEXT NOT NULL DEFAULT 'global',
  scope_value TEXT,
  reason TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ortho_perm_audit_ts
  ON ortho_permission_audit_logs (timestamp DESC);

CREATE OR REPLACE FUNCTION aqlan_ortho_permission_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF current_setting('transaction_isolation') = 'read committed'
        AND NOT EXISTS (SELECT 1 FROM ortho_permission_audit_logs) THEN
      RETURN NULL;
    END IF;
    RAISE EXCEPTION 'ortho_permission_audit_logs is append-only and cannot be truncated' USING ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'ortho_permission_audit_logs is append-only' USING ERRCODE = '23514';
END;
$$;

DROP TRIGGER IF EXISTS ortho_permission_audit_no_rewrite ON ortho_permission_audit_logs;
CREATE TRIGGER ortho_permission_audit_no_rewrite
  BEFORE UPDATE OR DELETE ON ortho_permission_audit_logs
  FOR EACH ROW EXECUTE FUNCTION aqlan_ortho_permission_audit_append_only();

DROP TRIGGER IF EXISTS ortho_permission_audit_no_truncate ON ortho_permission_audit_logs;
CREATE TRIGGER ortho_permission_audit_no_truncate
  BEFORE TRUNCATE ON ortho_permission_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_ortho_permission_audit_append_only();
`;

export const ORTHO_PRIVACY_PERMISSIONS_MIGRATION: MigrationFile = {
  version: "0167",
  name: "ortho_privacy_permissions",
  filename: "0167_ortho_privacy_permissions.sql",
  sql: ORTHO_PRIVACY_PERMISSIONS_SQL,
  checksum: checksumOf(ORTHO_PRIVACY_PERMISSIONS_SQL),
};
