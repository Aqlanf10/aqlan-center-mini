/** Shared with the independent restore hold and canonical authority installers. */
export const STAFF_LIFECYCLE_LOCK_KEY = "aqlan.canonical.identity.substrate.v1:public";
export const MIGRATION_TARGET_HELD = "MIGRATION_TARGET_HELD";

// Target-owned authority objects from the WORK protocol. Even a partial install closes legacy initialization.
const relations = [
  "staff_authority_control", "staff_identity_generations", "staff_identity_subjects", "staff_identity_state",
  "staff_identity_binding_events", "staff_identity_current", "staff_authority_identity", "staff_execution_epochs",
  "users_staff_subject_identity", "staff_restore_hold",
];
const functions = [
  "staff_restore_hold_guard", "staff_authority_control_guard", "staff_account_authority_epoch_guard",
  "staff_clinical_authority_epoch_guard", "staff_identity_history_guard", "staff_identity_state_guard",
  "staff_identity_subject_guard", "staff_identity_event_guard", "staff_identity_current_guard",
  "staff_subject_identity_immutable", "staff_realm_identity_immutable", "staff_execution_epoch_immutable",
];
const triggers = [
  "staff_restore_hold_guard_row", "staff_restore_hold_no_truncate", "staff_authority_control_guard_row",
  "staff_authority_control_guard_truncate", "staff_account_authority_epoch", "staff_clinical_authority_epoch",
  "users_subject_identity_immutable", "staff_realm_identity_immutable", "staff_execution_epoch_immutable",
  ...["staff_identity_generations", "staff_identity_subjects", "staff_identity_binding_events"]
    .flatMap(name => [name + "_immutable", name + "_no_truncate"]),
  ...["staff_identity_state", "staff_identity_subjects", "staff_identity_binding_events", "staff_identity_current"]
    .map(name => name + "_guard"),
  "staff_identity_state_no_truncate", "staff_identity_current_no_truncate",
];

export async function requireLegacyTarget(client) {
  const { rows: [row] } = await client.query(`
    SELECT EXISTS (
      SELECT FROM pg_catalog.pg_class c
        WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[])
      UNION ALL
      SELECT FROM pg_catalog.pg_proc p
        WHERE p.pronamespace='public'::regnamespace AND p.proname=ANY($2::text[])
      UNION ALL
      SELECT FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
        WHERE c.relnamespace='public'::regnamespace AND t.tgname=ANY($3::text[])
      UNION ALL
      SELECT FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
        WHERE c.relnamespace='public'::regnamespace AND NOT a.attisdropped AND (
          (c.relname='users' AND a.attname IN ('authorization_mode','authorization_epoch','staff_subject_id')) OR
          (c.relname='parties' AND a.attname='clinical_authority_epoch')
        )
    ) AS held`, [relations, functions, triggers]);
  if (row?.held !== false) throw new Error(MIGRATION_TARGET_HELD);
}

/** A restore uses one dedicated connection from preflight through verified replay. */
export async function acquireRestoreLifecycleLock(client) {
  await client.query("SET lock_timeout = '30s'");
  await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [STAFF_LIFECYCLE_LOCK_KEY]);
  const {rows: [row]} = await client.query(`
    SELECT EXISTS (SELECT FROM pg_catalog.pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) entry
      WHERE s.setrole=0 AND s.setdatabase=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
        AND split_part(entry,'=',1)='aqlan.inventory_target') AS bound`);
  if (row?.bound !== false) throw new Error("INVENTORY_TARGET_RESTORE_HELD");
}
