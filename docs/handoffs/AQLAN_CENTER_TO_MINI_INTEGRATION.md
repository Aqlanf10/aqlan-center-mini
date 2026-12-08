# Aqlan Center → Mini / Staging-only integration

This is the integration baseline and preflight, **not** a merged clinical release. Do not deploy it.
- Mini Staging live baseline: `6dcd71cb7560e197d55752a888a3f3813035695f`.
- Source experimental PR #54: `fce3e208a01a289886108f35ce8fbcedbbe97f0c`.
- Source unified orthodontic preview: `2a043beb6efc6c77b83542d5e67db25d2887d9af` (includes that #54 snapshot). Reconcile newer approved source heads before rollout. Do not describe unfinished Antigravity work as transferred.
- Source comparison point: `53c4be78563dede5f57568d3f3acf26039f201c2` (base of experimental PR #54, not an assumed Git merge ancestor of Mini Staging).

## Measured scope
Source comparison: 1,702 changed entries. Three-way rehearsal using the pinned source comparison point:
199 conflicting paths; 17 source migration entries added or modified. Full source tree versus live
Mini Staging: 2,749 paths changed. The raw merged tree is **not** a candidate: it can replace Mini
numbering and restore contracts and drop target-only migrations. For example source 0106 owner setup
and Mini stage-recovery 0106 orthodontic assessment are different migrations; never rewrite either
published history or blindly copy the registry.

## Product boundary
Move experimental governance, owner tools, workforce/HR, clinical workflows, finance, lab/inventory,
printing and reports. Replace the **visible Mini Staging orthodontic workflow** with the source unified
unit (Treatment → Orthodontics, adjustments first, new ceph editor). Existing clinical records and
archive access stay intact; verify source and destination record shapes before mapping them.
Do not copy experimental patient-number authority, the Studio handoff, test lineage, or any database
contents, files, credentials, or environment configuration. Mini issues numbers from its own source.

## Integration order and gates
1. Freeze reviewed source heads; acknowledge pending work separately. Rebase onto the actual Mini
   Staging release after any previously approved release prerequisites. Recompute the conflict list.
2. Reconcile schema by capability and existing receipts, not just file names. Preserve existing Mini
   migrations; add new migration IDs only after mapping application and restore registries.
3. Integrate owner/governance and staff/HR, finance, laboratory/inventory, exports/printing, and unified
   orthodontics in the same candidate, with per-domain tests and explicit review of mixed patients,
   imports, availability, and backup/restore callers. Never replace the full database/configuration.
4. Run the committed-tree number guard, then independently test actual patient creation across workflows
   on an isolated synthetic copy, old IDs, concurrent issuance/retries, independent reservations, and
   restoration of an older snapshot with the next number protected. The file guard cannot prove mixed
   helpers (for example lib/db.ts and the patient creation routes) still behave the same.
5. Test old case/history access, the new adjustments and ceph workflow, permissions, reporting and
   financial invariants before publishing to Mini Staging. Production and source references stay untouched.

From a clone with the verified Mini Staging commit:
`node scripts/verify-mini-port-boundary.mjs <verified-staging-SHA> HEAD`.
The guard deliberately blocks changes to existing migrations and restore boundaries; a separate
review is required before changing this policy. It also rejects newly introduced references to
the experimental numbering authority in shared callers.

## Incremental status (not a deployable release)
- Registered receipt printing is integrated on the review branch. It does not change numbering or schema.
- The source orthodontic clinical calculation, templates, catalogs, and approval core are now staged
  with five source-derived synthetic tests. The application does not call this new core yet:
  the visible workspace, existing patient histories, authorization, and persistence still need integration.
- The larger rehearsal identified nine shared paths carrying experimental numbering references even
  when all originally protected files were unchanged. Those paths require explicit separation; passing
  a file guard alone does not prove correct numbering behavior. The larger rehearsal is not this branch.


### Functional slice after the first review batch

- At the Mini patient-file entry point, Treatment → Orthodontics now opens one workspace with
  adjustments first; the existing Mini studies/history and permission model remain intact. This is
  not proof that the independent experimental cephalometric editor or its storage adapter is ported.
- At HR → owner contract-trash panel, the protected owner can preview, move and restore an eligible
  unsigned/unapproved draft for 30 days; original contract IDs are preserved and writes are audited.
  Approved/signed/linked contracts remain outside trash. Employee/account lifecycle and owner clinician
  binding are not implied by this slice.
- Leadership presentation uses the existing Mini authorization and accounting endpoint; no broader
  live finance access or experimental reconciliation commands are introduced by that slice.
- Isolated evidence: contract trash 36 tests; unified orthodontic navigation and surrounding
  workflow/restore checks 113 tests, plus targeted type checks. No deployment or live migration.
