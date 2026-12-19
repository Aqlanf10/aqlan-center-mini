# Ortho Follow-up Coverage Migration Proposal (Pending Dot Numbering)

The required DDL for `ortho_followup_coverage_revisions`, `ortho_followup_coverage_rejections`, `ortho_adjustments.followup_coverage_revision_id`, `visits.ortho_followup_coverage_proof`, and the 7 immutability/proof triggers already exists byte-for-byte identically at:

- `migrations/stage-recovery/0079_ortho_followup_coverage.sql`

This branch intentionally does **not** promote or renumber `0079` into `migrations/`.

## Runtime Safety Until Activated
- `followupCoverageAvailable(db)` in `lib/ortho-followup-coverage-db.ts` checks table, column, and trigger presence explicitly.
- When `0079` is not yet activated:
  - `GET /api/ortho/[id]/followup-coverage` returns `{ enabled: false, canEdit: false, current: null, applicable: false, sources: [...] }`.
  - `POST /api/ortho/[id]/followup-coverage` returns `503 coverage_not_ready`.
  - `PUT /api/ortho/[id]/followup-coverage` returns `503 coverage_not_ready`.
- No runtime DDL (`CREATE TABLE`) runs during HTTP requests.

## Pending Coordination
1. Dot assigns the active migration sequence number (`0151+`) and promotes `migrations/stage-recovery/0079_ortho_followup_coverage.sql`.
2. Coordinator registers `ortho.followup_coverage.append` in `lib/audit.ts` and updates `lib/clinic-reset.ts` table classification.
3. Optional: Coordinator adds `"ortho-followup-coverage"` to `lib/financial-command-journal.ts` for single-store cross-workflow arbitration.
