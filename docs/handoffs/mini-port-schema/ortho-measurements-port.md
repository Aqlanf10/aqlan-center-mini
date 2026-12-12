# Mini unified orthodontics: tracing and measurements replacement

Source: aqlan-center `feat/orthocore-unified-unit-preview-20261209` at
`6404af7ec5ed8f2fd27fbfbf53189962e76fdac5`. Target baseline: Mini
`integration/aqlan-center-to-mini-20261209` at
`ad512338ef359fe0d4faca0c7027ccb3475111f7`.

The existing transfer omitted the analysis navigation entry (**not** just CSS)
and the Mini workspace PUT intentionally retains the old analyses and cast
inputs instead of accepting new ones through generic whole-form saves. The
existing native ceph studies are separate persisted records; do not equate
them to the source's workspace JSON records or delete/overwrite them.

## Current foundation (not a replacement release)
- Mini can check lateral image kind, stage, patient/case associations and raster
  dimensions from a server-loaded clinical document, and compile tracing
  metrics from normalized landmarks and two-point calibration using the existing
  OrthoCore math. Numeric dimensions and the source come from server state;
  do not take them from the browser. The helper never signs or edits a record.
- Workspace projections enforce modality-specific read sections and the image
  grant for image-derived analyses. Keep unrelated records intact on saves from
  users whose view is filtered.

## Required before switching user paths
1. Wire the compiler through explicit append/sign commands with native Mini
   patient/case authority and a compare-and-set revision. Authorize in the
   transaction and hold a lock on the targeted document after the parent case.
   Preserve actor identity and audit. Keep a pending first signature distinct
   from final approval; require a second, distinct clinician on the same
   version; ensure no draft is consumed as an approved plan/report input.
2. Port the known source AnalysisTab/tracer UI and model measurements into the
   existing sessions-first workspace. Keep user-visible names Arabic without
   “Studio”. Fit the image, drawing and gesture origin to the **same** true
   aspect-ratio rectangle. Source uses a square numerical coordinate space
   in some geometry; do not let scaled display change persisted angles or
   distances. Key by patient/case, stage and source image. Protect dirty
   calibration and traces on navigation or image switch. Port cast measurements
   using Mini's native scope and server-side formula reconstruction, not a
   client-authored clinical measurement summary.
3. Put old studies under a historical read-only view whether draft or complete;
   preserve existing photos, measurements, print/report associations and IDs.
   Only remove redundant create/edit affordances or route old links into
   history once the replacement is verified. Leave other workflows, reports,
   numbering and stored data intact.
4. Before staging, run exact-head CI and a built browser journey with synthetic
   patient data: visible sessions first; open analysis; pick, trace, calibrate,
   save/reopen/reload; measurements available for the right case; two clinician
   signatures if approval is enabled; old study and printing still available;
   reception cannot browse tracing or images; distinct patients and sources
   cannot bleed into each other. No release on partial success.

## Draft writer checkpoint

The scoped POST on Mini's existing workspace endpoint appends a draft with the
server-resolved document and actor; it does not sign or change older studies. It
returns the revision and draft ID only after recording the snapshot and audit
within the existing transaction. Use `operation: "append-ceph-draft"` with
`expectedRevision` and `trace` containing `documentId`, `stage`, `system`,
`landmarks` and optional two-point `calibration`. Treat 409 as a conflict and
keep pending input visible. GET projects the draft by ceph and image access.

The generic PUT remains unable to alter analyses. No UI path was replaced yet.
The trace view must isolate local landmarks/calibration by document and stage,
read rendered bounds for pointer positions, and use actual dimensions for
computations instead of copying the source's square metric scale. Persisted
measurements and historic print/access must be tested before publishing.
