# Staff permissions: action coverage after #787

Review baseline: published Mini Staging 37963eb87c6ec9f13260d5f59d447b0ae296428c.
This increment closes gaps where the existing catalog already described an action.
The catalog's Classic crosswalk is not evidence of universal delegation. Role
eligibility, verified-owner protection, current defaults, patient/clinic scope,
clinician identity, and emergency-revoke evidence remain separate controls.

| Current catalog control | Additional entry points checked here | Boundaries kept |
| --- | --- | --- |
| Appointments: view | Availability, personal list for managers, inbound booking requests | Current roles and private response scope |
| Appointments: create / edit | Planned-visit schedule and rebook; manager editing inbound booking requests | Patient and booking business rules, no external portal changes |
| Visits: view / create / edit / delete | Readiness, waiting-list read/add, visit state/next/handoff, and existing delete route | Existing role sets; creating/reading/editing/deleting are separate controls |
| Prescriptions: view / issue and void | Patient history and suggestions; explicit revocation of issuance also blocks voiding | Patient scope and issuing-clinician checks are unchanged |
| Clinical documentation | Doctor chart, diagnosis and endodontic note creation | Existing patient and role boundaries; no admin semantics added |
| Clinic finance: view | Clinic financial reporting and reconciliation | Doctor projection and accountant scope remain unchanged |
| Inventory: view / manage | Item detail and editing, matching collection controls | Existing role and stock workflows; no procurement changes |
| Cephalometry: print | Comparison print page uses the same print permission as single analysis print | Clinical role and patient X-ray scope still apply |

The Settings entry remains `/settings/users`. The panel separates the saved
effective setting from unsaved changes and shows actual stored intent for
role and reception editors. Matching the role default is not proof of inheritance.
No new automatic grants are introduced.

## Remaining parity work

- Verify each new cross-role assignment and revoke without changing the
  person's job title or another account of the same role. Keep legacy
  inherited, explicitly granted and explicitly denied intent distinct.
- Use a separate, explicit, fail-closed contract for permissions that are
  not valid under the legacy role catalog. Do not reuse permissive legacy
  compatibility logic as a cross-role admission rule.
- Break down clinical scope, radiology, 3D/media, patient document lifecycle,
  doctor reassignment, and return scheduling into individually enforced
  commands. Clinical signatures and access to a specific patient's records
  require their own checks and cannot be replaced by a catalog toggle.
- Separate operational CSV scopes, waiting-list contact/history/actions,
  invoice corrections, procurement quantities versus pricing, supplier
  accounting, lab directory versus pricing, and fine-grained HR actions.
- Do not expose a new control before its allowed/denied behavior is verified
  on the actual entry point, with secondary print/export paths distinguished.
  Require synthetic owner and worker journeys; preserve auditing, owner-only
  governance, current branch boundaries, and current navigation.
