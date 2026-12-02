# Settings and staff permission parity on Staging

Reference: the owner-provided Google AI Studio OrthoCore workspace (two exports). AQLAN Center Mini stays the source of truth for identities, accounting and PostgreSQL data. Production publishing is on hold until the owner accepts the finished Settings and Staff Permissions on Staging; this branch is not the finished module.

## Reference-to-Mini gaps

- The reference has a separate module-oriented StaffAccessPanel in Settings, with a searchable employee selector, permission search, module accordions, review of grants and withdrawals, a change log, and visible scope, prerequisites and owner locks. Staging #660 only has role-specific controls under Users and Doctors, including the owner link and the mistaken-invoice permission.
- The reference backs the panel with current staff-access snapshots, revision-checked saves and a distinct audit endpoint. The exact #660 tree does not have these three endpoints, the reference server adapter, the staff-modules catalogue or the UI panel. Mini's existing inert capability catalogue is not a source of effective live access and must not become editable from the UI until real server enforcement exists.
- The dedicated Settings numbering screen is a presentation layer. Preserve the existing server gate and backup safeguards; this branch must not enable numbering or write a series by default.
- First increment: review changes in the existing permissions editor and show the linked clinician's recorded specialty. Do not mistake this for changing the existing policy, adding new permissions, or completing the full reference panel.

## Acceptance sequence

1. Build a coverage table of each proposed permission, current route decision, scope, role-default preservation, explicit prerequisite and test. Include patient records, appointments, visits and queue, clinical records, orthodontics and imaging, lab, finance, reports, inventory and purchasing, staff/HR, settings and audit. Classify each permission as backed and editable, explicit read-only, or missing. Do not expose unsupported controls.
2. Add one narrow live server slice at a time, starting with individual reception grants relevant to the owner: separate collection, printing one's own receipts, viewing the permitted patient's due amount, document upload, and clinical read. Preserve current permissions on migration. Do not import data or policies, make bulk role changes, or relax existing media restrictions. Review migration provenance, old backup restore and unmodified baseline access before enabling any slice.
3. Wire the owner-managed editor to exact server snapshots with a version comparison, explicit scope, grant/revoke preview and audit. Preserve verified owner protection, no granting beyond delegated scope, no self-elevation, no hidden prerequisites, no misleading effect on an unaccepted save. Extend scope module by module against the coverage table; never use the reference UI or the inert catalogue alone as proof.
4. Verify two synthetic staff members with the same role can differ, a just-revoked permission is denied on their next normal request without logging out, unrelated rights remain unchanged, and stale saves cannot overwrite newer selections. Cover mobile/desktop Arabic RTL, correct account selection, unlinked/inactive/ambiguous clinician title behavior, and exact build plus synthetic PostgreSQL/HTTP/browser checks. Verify the deployed Staging user journeys before asking the owner to accept the panel. No main merge or Production action under this work.

## Reception pilot (later increment; not a full release)

A verified owner can edit three existing reception grants separately through the new staff-access workspace. The route changes the already-enforced legacy fields, uses no new database objects, checks an exact snapshot before writing, and saves the specific changes and reason with the audit row in the same transaction. The old Users editor presents the same revision and is also guarded at the final SQL write, so leaving an older edit open cannot silently reverse a newer central change. Reload the account after a conflict.

The pilot does not enable editable controls for clinical records, integrations, reports, lab, HR, inventory, or other scopes yet. The existing revision is a content fingerprint, not a monotonic counter. Do not promote a broader feature until the module-level writer and request enforcement inventories are complete and the exact built browser smoke proves same-session revocation without touching real money or patients.
