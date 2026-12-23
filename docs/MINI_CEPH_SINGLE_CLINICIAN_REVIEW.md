# Mini: responsible clinician and optional second review
Owner decision 2026-12-22. One responsible clinician may approve a calibrated,
saved lateral cephalometric trace; independent second review is optional.
The native command targets the persisted analysis ID/version and current
workspace revision, re-verifies the original document scope and raster geometry
and recomputes readiness before signature. Identity comes from the session,
not the submitted JSON. Generic measurement approvals remain disabled in the
native workspace. The dedicated approval right is subject to existing central
patient/image permissions and narrowing-only 0095 rules. Non-owner admin
accounts cannot sign a native trace. The second reviewer must be distinct.
Both the workspace revision and general audit are written atomically.
The active editor only approves an opened, unchanged saved version.
Historical pending reviews are not silently promoted; historical dual reviews
remain valid. Edited signed native geometry is saved as a new draft, preserving
the signed original. The 0097 legacy writer clears signatures on an authorized
reopen. Existing migration 0168 stays immutable; additive 0171 changes only
the mandatory-second check and preserves the distinct-review constraints.
The legacy reader cannot safely be rolled back after new one-clinician writes;
use a forward fix instead. Do not deploy pending full CI and review.
No clinical data or AI-model weights are modified by this branch.
