# Studio governance and numbering integration candidate
Staging review only. Candidate base: Mini Staging `6dcd71cb7560e197d55752a888a3f3813035695f`.
No clinic database, production runtime configuration, or numbering activation is changed by this branch.

## Reused and integrated
- Studio per-employee directory, Arabic module and action search, 10 module groups and 69 reference actions. The UI only mounts Mini's existing verified-owner controls for reception, cashier and accountant. Reference actions are not grants and cannot mutate data.
- The governance employee link, drawn from the Claude/Codex UI pattern, is resolved only against the verified owner's roster. Mini remains the source of role enforcement, revisions, audit and finance visibility. The panel links to Mini's own readiness checks, not the Studio progress calculations.
- The existing Mini #662 editor is already in the Staging baseline. The port strengthens its fail-closed UX: access errors hide the editor, a new prefix requires a deliberate starting number, and the preview does not reserve a number.
- Selected #661 backup/restore compatibility preserves the legacy archive shape only when the same snapshot contains the validated preflight marker and both extra fields are empty. A stage-legacy CLI restore remains local and guarded. No legacy stage-only apply/undo SQL or CI trigger was imported.

## Not enabled
The newer Studio export contains empty policy/authority dependencies. Its full server-side matrix, Claims v3, and stage attestation were not copied. Manager, clinician and service-worker controls are not presented as editable unless backed by a verified canonical editor. Keep the existing authority, restore and rollback gates intact.
Before enabling numbering, demonstrate verified owner denial boundaries, independent reservation, an unused first number, preservation of old numbers and the high-water mark through an isolated restore, and safe return to the previous series. Do not infer activation from a healthy app or a green build.

## Follow-up on the same branch
- Mini's owner-only Governance Readiness screen uses the live numbering prerequisite read, not a copied Studio milestone report. It never certifies a release or exposes a number or authority identifier.
- The central patient module includes the existing doctor's patient-creation permission, for one active doctor at a time. It does not change patient scope, imaging, finance or other doctor grants; existing revision checks fence both editors. The audit is in the same transaction as the permission change.
- The Studio Leadership presentation is adapted to Mini's existing five tabs and read-only data contracts. The donor Trial Balance card is not imported: it uses an initialization write and does not match the existing Mini interface.
