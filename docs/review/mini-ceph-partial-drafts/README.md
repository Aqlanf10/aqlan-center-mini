# Mini ceph partial drafts — local review batch

Base: `Aqlanf10/aqlan-center-mini`, remote branch
`integration/aqlan-center-to-mini-20261209`, verified at
`a966ba71daaad18a153613f1f8b481480c4a5760` by `git ls-remote`.
Work was performed in a separate detached worktree. No remote branch, push,
merge, deployment, Railway operation, or production data was used.

## Source inventory before editing

- `lib/mini-unified-ortho-navigation.ts` places sessions/adjustments first.
  `components/ortho/AdvancedOrthoWorkspace.tsx` mounts the existing native
  ceph editor inside the patient's orthodontic workspace. No tabs are removed.
- `MiniCephAnalysis.tsx` uses the same true-width/height rectangle for image,
  pointer input and SVG; image natural dimensions must match the document.
  It already supports two-point calibration, landmark placement/nudging/removal,
  undo, zoom, contrast, dirty-navigation guards and saved draft reopening.
- `mini-ortho-ceph-trace.ts` computes in actual raster coordinates. The existing
  rectangular fixture gives SNA 45 degrees; the explicit occlusal-line fixture
  gives Wits 3 mm. These are synthetic geometric checks, not clinical validation.
- `mini-ortho-ceph-draft.ts` resolves and locks the source document within the
  patient/case, appends versioned drafts by image/stage, and preserves older
  analyses. The workspace writer handles revision checks and audit.
- Workspace reopening also checks raster dimensions, source image and stage.
  `MiniCephArchive.tsx` separates case-linked studies from unlinked patient
  history and offers read/print links, without reviving the old drawing editor.
- Frontal/photo tools, cast/space/Bolton tools, sessions, reports and presentation
  export already have source implementations. Their completeness is not claimed
  by this ceph-only change.

Comparison references available inside the repository:
`docs/handoffs/AQLAN_CENTER_TO_MINI_INTEGRATION.md` and
`docs/handoffs/mini-port-schema/ortho-measurements-port.md`. They describe the
required native entry, true raster geometry, scoped drafts and historical read
access. Some progress notes predate the current source. No reference repository
was bulk copied. The older two-clinician proposal was not implemented: the
current task explicitly excludes it.

## Confirmed gap and fix

The shared Mini compiler rejected any valid draft with no computed metric.
That disabled the UI save button and also rejected persistence/reopening of
incomplete work. Three regression fixtures failed before the fix: a single
landmark, calibration only, and removal of all landmarks.

A validated incomplete trace can now be saved/reopened as a draft. Missing
measurements remain null and readiness rules remain unchanged. The UI explains
that the clinician can save now and continue placing landmarks. The same
validation of coordinates, scale and document scope still applies. Empty draft
revisions are allowed so removing all points can be persisted without restoring
an earlier trace unintentionally. No schema, role, account or numbering changes.

## Validation

Results are recorded in the batch handoff after execution. The browser regression
uses the ordinary patient Treatment → Orthodontics entry, checks adjustments
first, then exercises the existing analysis tab. It uses three synthetic rasters
(two in T0, one in T1), saves/reopens each single-point draft, saves a calibration-
only revision, reloads and switches to a different case. HTTP/browser runs use
an isolated local PostgreSQL cluster and synthetic fixtures only.

## Next review order

1. Finish any further confirmed ceph gaps after this reviewed batch; do not
   rebuild already verified rendering/calibration/archive functionality.
2. Frontal analysis and photo workflow (including whether partial progress needs
   the same save/reopen contract; no change to this modality in this batch).
3. Model measurements, space analysis and Bolton.
4. Sessions/adjustments, reports, case-presentation export, and existing
   appointment/financial links. Preserve existing roles and production settings.

Remote CI and staging acceptance remain the supervising maintainer's work after
review. This local batch does not claim CI or clinical accuracy.

Reproduction commands (Node 22, dependencies installed with `npm ci`):

```sh
npm test -- __tests__/mini-ortho-ceph-trace.test.ts __tests__/mini-ortho-ceph-draft.test.ts __tests__/mini-ortho-ceph-draft-route.test.ts __tests__/mini-ceph-landmark-edit.test.ts __tests__/mini-unified-ortho-navigation.test.ts
npm run build
# TEST_DATABASE_URL must point only to a disposable local PostgreSQL cluster.
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:security-http -- __tests__/security-http/ortho-workspace-case-switch-ui.test.ts -t 'saves incomplete ceph|saves and reloads tracing|nudges, removes|opens unlinked legacy'
```

The HTTP harness creates and drops `aqlan_sec_http`. Do not point it at a shared
or production server. The selected tests use synthetic data and normal clinical
flows; the broader security/exploit suites were not run.

Final local results:

| Check | Result |
|---|---|
| Focused unit suites | 23 passed across 5 files |
| Existing built ceph geometry, point editing and historical read/print journeys | 3 passed |
| New patient-entry partial draft/image/stage journey | 1 passed on final corrected test; 11 other tests intentionally filtered |
| Build | Passed, Node 22.24.0 / Next 16.4.5 from lockfile |
| ESLint on 5 changed TypeScript/TSX files | Passed |
| `git diff --check` | Passed |

The four distinct browser tests were verified across two final runs: the three
existing journeys passed while the new test still needed selector/navigation
corrections; its final separate rerun passed. Reloading the ordinary entry returns
to sessions, so the test reopens the analysis tab after reload. No application
change was needed for those test corrections. The build emits one dynamic
filesystem tracing warning from unchanged `lib/migration-files.ts`.

The preinstalled environment had Node 24 / Next 16.4.2. Those initial results were
superseded by the locked-dependency Node 22 build and tests above. A user-local
PostgreSQL 16 runtime under `/tmp` supplied only disposable synthetic databases;
no project dependencies or lockfile were changed to provide it.

Not verified: full repository CI, staging execution, real radiographs or clinical
accuracy. No external provider, automated landmark inference or patient data was
used. Subsequent modality/workflow batches remain in the order above.
