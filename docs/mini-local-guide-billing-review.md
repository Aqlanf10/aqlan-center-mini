# Independent review — 17 December 2026

Parent: `d35b779bf2b4566431f98c4a7d25827feedaeba1`, frozen deployed Staging `2052e174287a0d2c683f99a77aa9b24ed70775d7`. No changes to the original handoff branch, UI, app API, roles, database, weights or deployment.

**Source defect**: the old registry refers to `/billing` and `/orthodontics`; the app tree at the pinned SHA contains `/finance` and `/ortho`, not these old directories. No redirect for these paths was found in next.config.ts or proxy.ts. This is a source review, not a built-browser result. The actual invoice route is the patient Account tab (app/patients/[id]/page.tsx, lines 108, 1394 onward) and PatientLedger.tsx (lines 510, 687–741, 1626–1631, 1869–1870, 2010, 2070). TreatmentEntryChoice.tsx shows «العلاج الجديد». FinanceKpis.tsx (272–280), finance/page.tsx (789–828), QuickCollectModal.tsx and CollectPaymentModal.tsx (156, 238–270, 349, 391) show the collection workflow. Invoice save and payment are separate. The new optional **review** mode pins seven actual source blobs and fails closed for billing if any is missing or changed; it never falls back to the older billing guide. It performs no model inference, and refuses ambiguous ranking in other modules rather than choosing. Other guide content is still the original, and is not re-certified by this change.

## Reproducible checks
```bash
cd scripts/mini-local-guide
python -m unittest -v test_billing_review.py
python offline.py review_compare.py
python offline.py guide.py --fixture desk --review-no-model
```

This run executed three pure Python test methods (15 focus cases, missing/modified source witness and wording assertions), all successful. Original retrieval.py was reproduced with exact Git blob `7728e7fdfb300d301b2029d7290227e5935bbef8`; comparing unique candidate selection (no Qwen, ambiguity means None) on the 15 normalized billing phrases against old registry steps gives 10/15 versus 15/15 for the new explicit focus rules. Old selector mistook a compound receipt/close question for shift guidance, mistook a prerequisite question for step 4, and abstained on two plain invoice-start phrases. The last compound question is intentionally refused by the single-clause selector; Guide splits compound questions separately. This is a **small, inspected regression set**, not a blind test or a full assistant accuracy result. The full new Guide/registry comparison and positive source validation at checkout were not executed in this run; `review_compare.py` is provided for that next check. No training or claims of Qwen improvement.

Local review container: Node 22.16, Python 3.13.5, about 5.8 GiB RAM, 5 CPU slots, ~30 GiB free disk, no visible nvidia-smi or llama_cpp. Not the clinic computer. No model loaded, no connection to patient data or provider. This branch is review-only; standard GitHub CI does not execute these Python tests. Prior handoff run 49954865440 was still in progress at review; never interpret its status as Python acceptance.

**Hold**: source verification in review mode is not session/RBAC proof. Before application integration require an independently reviewed UI/browser witness with synthetic admin/reception/doctor, scope verification and detailed grants, new untouched scenarios, and source audit for remaining modules (especially ortho). Do not merge or deploy.
