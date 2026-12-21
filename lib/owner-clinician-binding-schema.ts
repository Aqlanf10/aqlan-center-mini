/**
 * Byte-identical runtime mirror of migrations/0169_owner_clinician_binding.sql.
 * Register OWNER_CLINICIAN_BINDING_RUNTIME_MIGRATIONS in lib/db.ts via applyRuntimeMigrationFiles
 * so migrate() and ensureSchema() converge to the exact same SHA-256 checksum and PG18 catalog.
 */
import { checksumOf, type MigrationFile } from "./migration-files";

export const OWNER_CLINICIAN_BINDING_SQL = String.raw`-- 0169: Append-only idempotency and audit runs for verified owner self-clinician binding/unbinding.
-- No data backfill and no mutation of historical visits, prescriptions, or doctor names.

CREATE TABLE IF NOT EXISTS owner_clinician_binding_runs (
  id UUID PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  intent_digest TEXT NOT NULL CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
  action TEXT NOT NULL CHECK (action IN ('bind', 'unbind')),
  clinician_party_id_before INTEGER,
  clinician_party_id_after INTEGER,
  hr_staff_id_before INTEGER,
  hr_staff_id_after INTEGER,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  response JSONB NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS owner_clinician_binding_runs_owner_idx
  ON owner_clinician_binding_runs (owner_user_id, created_at DESC);

CREATE OR REPLACE FUNCTION aqlan_owner_clinician_binding_runs_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'owner_clinician_binding_runs is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS owner_clinician_binding_runs_append_only ON owner_clinician_binding_runs;
CREATE TRIGGER owner_clinician_binding_runs_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON owner_clinician_binding_runs
  FOR EACH STATEMENT EXECUTE FUNCTION aqlan_owner_clinician_binding_runs_append_only();
`;

export const OWNER_CLINICIAN_BINDING_MIGRATION: MigrationFile = {
  version: "0169",
  name: "owner_clinician_binding",
  filename: "0169_owner_clinician_binding.sql",
  sql: OWNER_CLINICIAN_BINDING_SQL,
  checksum: checksumOf(OWNER_CLINICIAN_BINDING_SQL),
};

export const OWNER_CLINICIAN_BINDING_RUNTIME_MIGRATIONS = [
  OWNER_CLINICIAN_BINDING_MIGRATION,
] as const;
