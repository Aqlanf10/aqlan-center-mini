# Classic `0097` Advanced Ortho Workspace & Local AI — Mapping to Mini (`0168`)

This document maps every feature in Classic `0097_ortho_advanced_workspace_ai.sql` against what Mini already provides (`0034`, `0051`, `0052`, `0140`, `0159`, `0160`, Ortho Studio, PowerPoint export) and what migration `0168_ortho_advanced_workspace.sql` adds.

| Classic `0097` Capability | Mini Status Before `0168` | Final Mini Implementation |
| --- | --- | --- |
| Base ortho cases, clinical problems, assessments, treatment strategy | Already existed (`0034`, `0051`, `0052`) | Preserved untouched |
| Ceph analyses & Ortho Studio PowerPoint export | Already existed (`0140`, `lib/orthocore/pptxExport.ts`, `ooxmlPptxWriter.ts`) | Preserved untouched — regression tested |
| Routine follow-up coverage & adjustment photo album | Already existed (`0159`, `0160`) | Preserved untouched |
| Optimistic-concurrency workspace versions (`409 workspace_version_conflict`) | Missing | Added in `0168` (`ortho_case_workspaces.version`) + `GET/PATCH /api/ortho/[id]/workspace` |
| Formal diagnosis approval & treatment plan approval | Missing | Added in `0168` (`diagnosis_approved_*`, `plan_approved_*`) + server audit (`ortho.diagnosis.approve`, `ortho.plan.approve`) |
| Dual-clinician ceph review (primary + independent second clinician) | Missing | Added in `0168` (`ceph_primary_review_*`, `ceph_second_review_*` + DB `CHECK` forbidding self-second-review) + `409 self_second_review_forbidden` |
| Explicit educational photo consent (`educational_photo_consent`, default `false`) | Missing | Added in `0168` (defaults to `false`) + audited updates (`ortho.consent.update`) |
| Verified media & derived image endpoints | Missing | Added `GET /api/ortho/[id]/media`, `GET/POST /api/ortho/[id]/media/derived`, `lib/ortho-media-verify.ts` |
| Adjustment draft endpoint | Missing | Added `POST /api/ortho/[id]/adjustments/draft` + audit (`ortho.adjustment.draft_create`) |
| Local deterministic ortho AI assistant | Missing | Added `POST /api/ai/aqlan-ortho` + `lib/orthocore/aqlanAiEngine.ts` + append-only `ortho_ai_usage_logs` (`mode = 'local_deterministic'`, `provider_id = 'local'`). External providers for patient photos/PHI are strictly refused (`403 external_ai_disabled_for_phi`); all outputs are unapproved drafts (`clinicianApproved: false`). |
