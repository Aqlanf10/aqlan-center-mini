/**
 * Runtime mirror for migrations/0168_ortho_advanced_workspace.sql.
 * Byte-identical SQL export + MigrationFile contract for Coordinator registration in lib/db.ts.
 */
import { checksumOf, type MigrationFile } from "./migration-files";

export const ORTHO_ADVANCED_WORKSPACE_SQL = String.raw`-- 0168_ortho_advanced_workspace.sql
-- Classic 0097 parity for AQLAN Center Mini:
--   1. ortho_case_workspaces: case-scoped advanced workspace with optimistic concurrency (version),
--      diagnosis approval, treatment plan approval, primary + independent second-clinician
--      cephalometric review, and explicit patient educational_photo_consent (default FALSE).
--   2. ortho_ai_usage_logs: append-only local-only deterministic AI draft assistant usage log
--      constrained strictly to mode = 'local_deterministic' and provider_id = 'local'.

CREATE TABLE IF NOT EXISTS ortho_case_workspaces (
  case_id INTEGER PRIMARY KEY REFERENCES ortho_cases(id) ON DELETE CASCADE,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  workspace_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ceph_study_id BIGINT REFERENCES ceph_analyses(id) ON DELETE SET NULL,
  ceph_calibrated BOOLEAN NOT NULL DEFAULT FALSE,
  ceph_landmark_count INTEGER NOT NULL DEFAULT 0 CHECK (ceph_landmark_count >= 0),
  ceph_clinician_approved BOOLEAN NOT NULL DEFAULT FALSE,
  ceph_approved_by TEXT,
  ceph_approved_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  ceph_approved_at TIMESTAMPTZ,
  ceph_second_approved_by TEXT,
  ceph_second_approved_by_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  ceph_second_approved_at TIMESTAMPTZ,
  diagnosis_approved BOOLEAN NOT NULL DEFAULT FALSE,
  diagnosis_approved_by TEXT,
  diagnosis_approved_at TIMESTAMPTZ,
  plan_approved BOOLEAN NOT NULL DEFAULT FALSE,
  plan_approved_by TEXT,
  plan_approved_at TIMESTAMPTZ,
  educational_photo_consent BOOLEAN NOT NULL DEFAULT FALSE,
  educational_photo_consent_updated_by TEXT,
  educational_photo_consent_updated_at TIMESTAMPTZ,
  last_client_request_id TEXT,
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ortho_case_workspaces_ceph_second_requires_first
    CHECK (ceph_second_approved_by IS NULL OR ceph_approved_by IS NOT NULL),
  CONSTRAINT ortho_case_workspaces_ceph_dual_distinct_username
    CHECK (
      ceph_second_approved_by IS NULL
      OR lower(btrim(ceph_second_approved_by)) <> lower(btrim(ceph_approved_by))
    ),
  CONSTRAINT ortho_case_workspaces_ceph_dual_distinct_user_id
    CHECK (
      ceph_approved_by_user_id IS NULL
      OR ceph_second_approved_by_user_id IS NULL
      OR ceph_approved_by_user_id <> ceph_second_approved_by_user_id
    ),
  CONSTRAINT ortho_case_workspaces_ceph_approved_requires_dual
    CHECK (
      ceph_clinician_approved = FALSE
      OR (
        ceph_calibrated = TRUE
        AND ceph_landmark_count >= 24
        AND ceph_approved_by IS NOT NULL
        AND ceph_second_approved_by IS NOT NULL
      )
    )
);

CREATE INDEX IF NOT EXISTS idx_ortho_case_workspaces_patient
  ON ortho_case_workspaces (patient_id);

CREATE TABLE IF NOT EXISTS ortho_ai_usage_logs (
  id TEXT PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_username TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('local_deterministic')),
  action TEXT NOT NULL,
  provider_id TEXT NOT NULL DEFAULT 'local' CHECK (provider_id = 'local'),
  model_name TEXT NOT NULL DEFAULT 'local-rules-v1',
  patient_id INTEGER,
  case_id INTEGER,
  phi_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  estimated_tokens INTEGER NOT NULL DEFAULT 0 CHECK (estimated_tokens >= 0),
  billed_cost_usd NUMERIC(10, 6),
  estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  summary TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ortho_ai_usage_ts
  ON ortho_ai_usage_logs (timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_ortho_ai_usage_actor_ts
  ON ortho_ai_usage_logs (actor_username, timestamp DESC);

CREATE OR REPLACE FUNCTION aqlan_ortho_ai_usage_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ortho_ai_usage_logs is append-only; rows cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS ortho_ai_usage_logs_append_only ON ortho_ai_usage_logs;
CREATE TRIGGER ortho_ai_usage_logs_append_only
  BEFORE UPDATE OR DELETE ON ortho_ai_usage_logs
  FOR EACH ROW EXECUTE FUNCTION aqlan_ortho_ai_usage_logs_append_only();
`;

export const ORTHO_ADVANCED_WORKSPACE_MIGRATION: MigrationFile = {
  version: "0168",
  name: "ortho_advanced_workspace",
  filename: "0168_ortho_advanced_workspace.sql",
  sql: ORTHO_ADVANCED_WORKSPACE_SQL,
  checksum: checksumOf(ORTHO_ADVANCED_WORKSPACE_SQL),
};
