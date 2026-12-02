# M4 migration rehearsal and M5 operating decision

**Decision on 2 December 2026.** The four reserved inventory proposals and the supplier-number companion ran on two disposable copies of published Stage. Existing records, migration receipts and supplier-number evidence survived replay and restart. The WORK identity, supplier transport, and live inventory switchover still require decisions and tests below. Routine staff access uses existing accounts and its separate 0146 migration.

## Sources and fixtures

| Input | Evidence used |
|---|---|
| Published Stage | `c070427beaf946a564a6a38e9f16a81af2c9d7dd`. Its migration CLI, runtime initializer, real patient search and staff lookup run from a fresh export of this commit. The normal registry has 68 receipts. The historical Stage profile has 101 after validation of a synthetic archive registry against all 33 pinned recovery files. |
| Claude WORK | `e01d667f5291cc5f541435edc70e166df8cab7af`. The script loads the exported SQL by the names in `docs/inventory/proposals/migration-manifest-20261027.json`. It also exercises WORK's read-only entry and substrate diagnostics. |
| Identity fixture | `__tests__/fixtures/staff-identity/frozen-0076.sql` at WORK, SHA-256 `f31ddf1462dc8d5db3c321b08044f58464f9af0be4b3b1088222a45fb5ebe0da`. The experiment rolls the entire fixture back. |
| Source contract | WORK `docs/security/staff-cutover/HANDOFF.md` (M0–M5 plan and remaining work); `docs/review/WORK_PAUSED_HANDOFF_20261101.md`; `docs/inventory/CANONICAL-RESTORE-PROTOCOL-20261028.md` §§3.0, 5.6, 5.8. The last document defines the sixteen H, P and O observations. |
| Runtime | PostgreSQL 18.6 in a fresh loopback-only Docker cluster with temporary in-memory database storage. All accounts, stock, supplier documents, patients and commands are synthetic. The image used was `sha256:c293117fcecda7344b5480222e813b9f673d7abd69b1dd95eff239b768b04f59`. |

## Reproduce the rehearsal

Run from the repository with its installed lockfile dependencies, both source objects in Git, Python 3, and the local `postgres:18-alpine` image. Each command builds and removes its own disposable cluster. The script accepts no database URL. The two profiles can run independently.

```sh
python3 scripts/rehearse-claude-inventory-schema.py
python3 scripts/rehearse-claude-inventory-schema.py --archive-profile
```

| Proposed sequence | Source and result |
|---|---|
| 0076 frozen identity | In a transaction, WORK's entry classifier selects legacy on the Stage baseline and canonical as soon as the footprint appears. All synthetic accounts still have legacy mode, the control is unbound and both owner columns are null. WORK's exact substrate diagnostic refuses the incomplete catalog with `STAFF_IDENTITY_SCHEMA_DRIFT`. Adding a marker from the competing realm proposal in the same aborted transaction produces `STAFF_IDENTITY_PARALLEL_SCHEMA_REFUSED`. The independent subject column on users, new execution epochs and second authority realm in the competing source would introduce those refused markers. |
| 0083 procurement | The WORK and Stage proposal files have identical Git blobs. Creates the procurement and stock evidence objects used by the later steps. |
| 0084 custody | The two source files also match byte for byte. Starting here on an untouched baseline fails on the missing procurement location relation and rolls the transaction back. It succeeds after 0083. |
| 0085 supplier finance | Adds invoice roots, revisions, postings, cancellations and views. The manifest's empty existing-table-changes list omits triggers installed on existing `payables` and `payable_adjustments`. Existing unlinked payable edits and adjustments succeeded with those triggers active, including the deferred checks. |
| Supplier-number companion to 0085 | The installer encounters an existing numbered supplier document and backfills its exact first-version claim. After restore, the source insert triggers independently regenerate a claim with identical document, timestamp, actor, version, invoice ID and key. A two-way SQL `EXCEPT` is empty on both sides of the round trip. |
| 0086 command lifecycle | Restores three synthetic bindings (pending, retired, completed), a retirement and an immutable result, preserving the original identifiers, realm, subject and transaction facts. Consumers still need independent proof of the issuing account's continuity before acting. |
| Unnumbered supplier transport | The older manifest records an outstanding identity/restore dependency. WORK subsequently moved admission into `canonical-operation.ts` and uses its verified durable session, subject and generation. Published Stage lacks that runtime. A successful SQL parse would not satisfy that caller contract. 0087 is already the published agreement-reminder migration; the rehearsal allocates no numbers. |

Both profiles created all 39 declared tables/views across the proposals and companion. Re-applying the exact SQL preserved the synthetic history and the registered migration rows. A real PostgreSQL fast restart changed the postmaster start time. The previous application's initialization, patient search and current-account lookup then worked on the augmented database.

A second database was restored from the baseline backup, then received the proposal schema and selected business tables in foreign-key order with their triggers active. Hashes of every row in the selected tables, including the reconstructed supplier claim, matched the source. A third database was independently restored to the original baseline. The corresponding 68 or 101 migration receipts and original staff, supplier, patient, payable, adjustment, stock and movement rows matched, and the old Stage readers worked there. Both target databases were checked for the absence of WORK authority and supplier transport tables.

**Native archive replay.** The rehearsal first reproduces the frozen supplier-number trigger's failure when a native data-only dump sets an empty search path, and verifies that the failed transaction inserted no invoice. It then applies the independent forward reconciliation in `schema/inventory-archive-trigger-path.sql` twice. This pins the eight business triggers to the installed schema. The unchanged native exports replay in dependency order with their original search path; invoice claims are rebuilt by their own triggers and checked against the source in both directions. The published migration files and receipts remain byte-for-byte intact. This reconciliation belongs to the optional synthetic inventory profile.

## M4 transition matrix

“WORK evidence” records the state documented in the locked source. “Stage evidence” records the scope of this rehearsal or the separate existing-account round trip. A source-only proof does not qualify a Stage cutover.

| Case | WORK evidence | Stage evidence and outstanding check |
|---|---|---|
| H1. Hold committed before replay | Reviewed refusal on nonempty and identity-bearing targets | Synthetic schema dependency failure rolls back. A durable WORK pre-replay hold with an injected commit failure still needs integration. |
| H2. Password login during and after replay | Built source journey returns maintenance during both intervals | Existing-account two-binary rehearsal covers public gateway hold. Stage needs timing against the actual restore transaction for a future WORK issuer. |
| H3. Legacy cookie and direct writer while held | Authenticated built-source read and write refusals | Existing-account gate proves public requests are held when the old binary is running privately. Direct writer admission under a WORK lifecycle fence remains a separate integration test. |
| H4. Source and pre-hold target cookies | Built source journey tests a valid foreign cookie and an already-ready target | No WORK session is issued here. Both cookie origins must be tested on the future target/session combination. |
| H5. Restart and failed preparation | Source covers a new connection and a second restore attempt | PostgreSQL and the old Stage application readers restarted successfully. A persisted canonical hold during failed preparation requires the WORK restore mechanism. |
| H6. Hold immutability | Source tests update/delete/truncate and hostile search paths under a nonowner application role | Future Stage operator, application and replay roles need separate ownership and grants and an independent privilege check. |
| H7. Seal admits the prepared owner | Source uses an isolated synthetic seal | The frozen probe proves unbound state and no new owner. A reviewed preparation/seal service and owner acceptance are outstanding. |
| P1. Business replay and number reconstruction | Source covers posted, cancelled and pending supplier history | Both Stage profiles preserved the selected legacy, invoice, pending, retired and completed fixtures. Number claims reconstructed exactly. The separate PostgreSQL 18.6 test in `__tests__/postgres/inventory-supplier-command-restore.test.ts` restored the application SQL and full tar.gz archives onto distinct explicitly proposal-provisioned targets. It verified posted SAR, cancelled USD, the reversal and both official-number claims, audit and command history, and refusal of pending execution or retirement under a different realm or generation. |
| P2. Historical reads after seal | Canonical source read following synthetic seal/confirmation | Stage's published patient and staff readers were exercised. Post-seal supplier/finance historical reads require a verified target principal. |
| O1. Owner releases held intent exactly once | Source R5 design and refusal checks | No recovery operation is exposed by this rehearsal. Positive release and subsequent admission remain open. |
| O2. Delegate cannot release | Source refusal for delegate and owner through the ordinary execute/retire path | Stored identity and intent evidence survived replay. The target recovery entry point needs direct delegated-user refusal coverage when introduced. |
| O3. Owner revoked while waiting | R5 design | Must demonstrate fresh owner proof after acquiring the original operation lock. |
| O4. Lost response / duplicate request | R5 design | Must replay one durable recovery outcome and one audit row. The migration replay above exercises DDL idempotence only. |
| O5. Concurrent recoveries | R5 design | Must serialize two independent recovery transactions on one held source intent. |
| O6. Already committed result | R5 design | Completed and retired evidence survived the drill. A future recovery writer must refuse a committed posting/claim/binding with every table unchanged. |
| O7. Recovery audit fails | R5 design | Must inject an audit failure and verify atomic rollback of the release, retirement and related writes. |

D1 in WORK covers the race between initialization writers and a restore lifecycle fence. B2 designs account-specific binding revisions, v2/dual/v3 issuance and acceptance, and both rollback transitions. The existing-account path has its own fresh owner proof and signed session contract. Holding the public gateway during rollback and running the frozen schema diagnostics does not exercise D1 or B2's claim transition.

## M5 operating decision

| Phase | Evidence and decision |
|---|---|
| Before a future owner trial | Record the exact application and rollback binaries, both source commits, installed registry receipts, backup digest and integrity check, separate external proof and recovery ownership, and the current target state. Require an isolated app service, database, secrets, volume and ingress. Verify that the app and replay identities cannot own or remove the hold. |
| Start of maintenance | Stop ingress and background writers, enter the reversible hold, prove a fresh login and a previously signed request cannot write, and record the last accepted command and counters. Back up the unchanged target before schema changes. |
| Trial restoration | Restore to a disposable target; measure transfer, migration, trigger-preserving replay, ledger/source parity and operator checks at representative volume. Keep pending source commands inert. A disagreement in number claims, actor continuity, patient numbering, applied checksums or ownership ends the trial. |
| Return to the published application | Keep ingress closed while validating the old application on the restored target. Compare account roles/policies, audit, original stock and money evidence, patient-number cursor and external owner binding. Reopen the existing-account application only after the operator verifies those facts. Rolling back the binary on an augmented database and restoring the pre-change database were separate experiments. |
| Future identity cutover | The owner trial, target-side hold/recovery, complete H/P/O proof for the selected implementation and approval of an actual release window remain outstanding. Source credentials and numeric account IDs are insufficient to adopt a historical supplier command. |

The companion existing-account rehearsal, `scripts/verify-staff-access-roundtrip.mjs`, runs real standalone applications through the gateway. Its December 2 run used published build `kzX6cfhaz2x_w1saNmSJ2` and integrated build `p-pdojjh6Gws5L0AnPVxE`. SQL and full-archive restores retained 10 accounts, 13 audit rows, the patient-number cursor and the published registration-warning receipt. The old binary ran privately with public ingress held. Independent owner proof was checked on the restored candidate. This covers existing-account behavior.

Maintenance planning must use a measured backup-transfer interval, migration, replay, operator verification and fallback margin. The fixture measurements below include exercise overhead and omit network transfer, representative data volume and operator time. A clinic maintenance estimate requires a sized rehearsal.

| Measured fixture phase | Ordinary registry | Historical Stage profile |
|---|---:|---:|
| Published initialization and fallback backup | 5.73 s | 6.67 s |
| Opt-in DDL, number backfill, repeated application and checks | 3.65 s | 3.53 s |
| PostgreSQL restart and previous application checks | 2.74 s | 2.67 s |
| Two restores, ordered replay and previous application checks | 12.22 s | 13.38 s |

[Executable local rehearsal](../../scripts/rehearse-claude-inventory-schema.py) · [Existing-account two-binary rehearsal](../../scripts/verify-staff-access-roundtrip.mjs)
