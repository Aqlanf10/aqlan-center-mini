# Staging numbering cutover and promotion gates

Scope: AQLAN Center Mini, Staging only. No application deployment, production
deployment, database replacement, public database endpoints or changes to
clinical records are authorized by this document. Preserve #656 recovery
capability. Keep all data in rehearsals synthetic. Do not record passwords,
connection URLs containing credentials, or patient identifiers in release logs.

## What is verified and what is not

1. The legacy staging policy uses `minimum_next` and `version`, an independent
   old cursor, and `retired_patient_numbers`. Managed mode needs the new bridge
   and writer fence. Do not substitute the local-only bridge installer.
2. The existing separate Railway staging ledger passed a transaction-scoped
   exercise: P-07429, A-00001, retry from older inputs returned A-00002,
   rejection of a stale writer generation, and fallback to P-07430. All trial
   changes were rolled back. This was not an app creation or archive restore.
3. The existing two staging databases passed pinned certificate and full
   hostname verification. Shell TLS alone does not prove the real SQL bridge
   authenticates under a restricted role.
4. A two-column nullable rehearsal was applied and then reverted on Staging.
   On both executions the legacy next number was compared before and after.
   Reverted because an otherwise valid new export could contain these two
   fields but its historical replay target would not know them. Do not repeat
   the standalone schema change before the compatible exporter is tested and
   deployed on Staging. No managed choice was set.
5. The exporter patch in this branch retains the 0080 archive format only when
   the validated preparation marker is present and both new fields are null.
   Active managed numbering stays on its original strict backup path. Any
   non-null choice on a prepared-only schema fails closed; it is never silently
   lost. This is not an activation patch.

## Required sequence (stop at any failed step)

1. Pin the exact Stage app and record the database service and rollback point.
   Use the existing independent proof database; do not create a paid resource
   or copy production data. Confirm and restore an old synthetic archive in
   isolation, plus a new archive generated with a non-empty legacy policy.
2. Deploy and verify the compatibility exporter on Stage before applying any
   schema preparation. Rehearse the additive schema and guarded reverse
   migration on an isolated Stage clone; compare legacy cursor, historical
   patient numbers and retired-number history. No managed-ready marker yet.
3. Install the Stage bridge with a private schema and no PUBLIC execute, a
   trusted PostgreSQL TLS CA and full hostname verification, and a
   lineage/generation-bound issuer that cannot switch policy or write tables.
   Keep the owner-backed selection separate. Review the exact installation and
   recovery tooling first; don't run the repo's loopback-only workflow on
   Railway or install an extension into the public schema.
4. Record complete current and retired history before seeding. Re-check under
   a legacy-writer drain and transactional fence before accepting the managed
   writer. Reject mismatched history, generation, TLS or permissions. Once any
   custom number was issued, never return an older unguarded writer to service.
5. On Stage, verify that a non-owner cannot change the series, that the owner
   can choose it, that creating a synthetic patient from the app issues the
   expected number, and that ordinary writes and existing files still work.
   Restore an older synthetic archive to an isolated target and prove that the
   next issue does not repeat, including a retry and a return to P. Verify the
   managed-format archive path, no data loss, and rollback rules before
   declaring ready. Keep release evidence with the exact commit.
6. Production is a separate decision by the owner after Stage acceptance.
   Compare production schema to the tested baseline read-only, require an
   independently restored current backup, and prepare the exact reviewed
   version and runbook for that environment. Do not apply the Staging IDs,
   credentials, or ledger lineage to production.
