# Proposed Lab Operations Parity Migrations (Pending Dot Numbering)

These SQL files are **staged proposals only**. Do not copy them into `migrations/` until Dot assigns official sequential numbers (`0151+`) and updates `schema/*.json` + `docs/DATABASE_MIGRATIONS.md`.

## Application Order

1. `migrations/stage-recovery/0074_lab_work_intents.sql` (already present in Mini under `stage-recovery/`)
   - Creates `lab_work_intents`, `lab_work_members`, `lab_prescription_source_memberships`, `lab_work_commands`, and `lab_orders.lab_work_intent_id`.
2. `lab_ops_01_dispatch_and_units.sql` (from Classic `0101_lab_dispatch_and_units.sql`)
   - Extends `lab_work_intents.group_kind` to allow `'multi_crown'`.
   - Creates `lab_dispatch_task_grants` for revocable courier print delegation.
3. `lab_ops_02_custody_and_agreements.sql` (from Classic `0108_lab_operations_custody_and_agreements.sql`)
   - Adds custody & linkage columns to `lab_orders` and `appointments`.
   - Creates `lab_custody_handoffs` (append-only trigger), `lab_responsibility_handovers`, `lab_contact_attempts`, `lab_daily_piece_audits`, `lab_daily_piece_audit_items`, `lab_exceptions`, `lab_agreements`.

## Already Present in Mini (Not Duplicated)

- `migrations/0089_lab_shade_specification.sql` (structured VITA shade JSONB column + CHECK function).

## Clinic Reset Classification Note (`lib/clinic-reset.ts`)

Add the following operational tables to reset truncation order (before `lab_orders` and `parties`):
- `lab_custody_handoffs`
- `lab_responsibility_handovers`
- `lab_contact_attempts`
- `lab_daily_piece_audit_items`
- `lab_daily_piece_audits`
- `lab_exceptions`
- `lab_agreements`
- `lab_dispatch_task_grants`
