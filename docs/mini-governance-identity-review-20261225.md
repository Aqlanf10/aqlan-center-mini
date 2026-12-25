# Mini owner governance audit: identity, settings, visibility

Pinned base: `98f17c9468c3d10a030c6fd58cd9e16939cf1662` (PR #795, tree `d7c868e514dbd2e9a76a16fa23a9ec05f52fdb96`). Review branch only. No production data, project configuration, owner binding, migration, deploy or main update.

## Operation-to-grant acceptance matrix

| Operation | Grant / authority | Server guard | UI / positive and negative witness |
|---|---|---|---|
| Hide/show unit for selected employee | Verified owner, not role admin alone; different active target, reason + fresh revision | Existing GET/PATCH /api/staff-access/[id]/module-visibility: independent proof, target, revision, audit | Existing central ModuleVisibilitySection, 14 keys. Required real signed owner/two-reception test hides settings already open on A while B unaffected; hide still permits API 200, direct desktop/mobile screen blocked and persisted, show cannot restore a revoked grant |
| Change employee operation permission | Verified owner central editor; role-specific grant only, field-level check | Existing /api/staff-access/[id] and role-grants versioned audit; unknown keys reject | Existing Classic-style grouped panel; 11th Messages group ensures all keys shown once. Tests cover default/explicit grant/deny, peer isolation, owner immunity, no writes through legacy central-only receptionist keys. Actual owner settings grant/revoke/regrant produces 403/200 |
| Read settings | canViewSettings and role-specific projection | GET /api/settings basic allowlist for reception/doctor; restricted admin fields follow live finance, backup/export, staff and administrative rights; no secret values ever | Server-returned keys + live access filter the cards and categories. Restricted admin and receptionist HTTP/Chromium tests deny finance, private photo metadata, backup state and related versions; authorized basic view stays visible |
| Lab exchange-rate reference | Admin with view/edit lab order, manage accounting, view cost; reception existing view/edit and manage accounting (no cost read expansion) | GET /api/settings?projection=lab-fx returns only base currency, SAR and USD rates, separate from settings visibility/read grant, no metadata, balances, policy or totals | Existing LabOrderAccountingModal requests narrow reference; monetary-intent tests preserve price snapshots; authorized narrow GET 200 despite broad settings 403; revoked accounting and doctor denied |
| Edit/reset-to-default settings | Admin canViewSettings + live category edit grant; typed validation, system locks, reason and version | PATCH/POST /api/settings; existing audited/optimistic writes | Existing cards and edit modal close on grant withdrawal; settings contract tests preserved |
| Material deduction rates | Admin finance view/edit; doctor existing compensation policy scope; reception ineligible | GET /api/settings/material-rates, POST live finance edit | Existing admin editor; new restricted-admin/reception 403 witnesses |
| Settings change history / restore | canViewSettings + canViewAudit; restore requires category edit | GET /api/settings/history, original audited PATCH | Live link, direct page, restore button/modal permission checks, existing version conflict tests |
| Signed session live access | Matching current active account + live grant read; independent owner proof | /api/auth/me no default grants on failed second lookup (503), mismatched identity (401), unlinked clinician remains null | AppShell coalesces same-principal polling without aborting slow responses, only aborts superseded identity/unmount; removes stale duplicate badge access updates. Actual owner UI journey injects 5.3s delay on 4s poll; local deterministic component browser fixture has same case |
| Home/Today, My Work, patient direct route when explicitly hidden | Independent visibility, not changes to server operations | Each existing API still uses operation permission and record scope | Explicit hide maps Today/root/My Work and individual patient direct route; account fallback if no visible unit, no redirect loop. Accountant supplier-finance screen maps to Finance presentation |
| Accountant supplier reference | Finance `viewSuppliers` + live domain guard | role-routes exact normalized supplier page/API check alongside read-only allowlist | Positive and negative tests including trailing slash/POST denied; no stock module expansion |
| Additional domain grants | Existing historical scope, new exact grants where previously supported | Other domain agents implement these specific routes and transactional/clinical guards; shared catalog accepts role-eligible keys | Root integrates/tests final domain patches. New grants do not silently widen roles |

## Existing role ceilings and remaining cross-role expansion gaps

Grant toggles are role-eligible, not an unrestricted promotion mechanism. Visual
visibility cannot change the API role ceiling. This audit does not claim that
the owner can convert any role into any other without a deliberate workflow
and record-scope design.

| Role | Existing ceiling | Possible ordinary extension requires separate review | Protected invariant |
|---|---|---|---|
| Reception | Administrative patient/appointment/visit, lab workflow without cost read, scoped collection, operational reports, opt-in inventory/HR, basic settings | Carefully scoped stock procurement, task or additional business operations; separate read projections | No clinical image/record leak, no owner authority, no unauthorized receipt access, accounting locks |
| Doctor | Own patient/appointment scope, separate broader read, scoped or historical explicit finance grants | Specific business/workflow tasks or cross-unit operations with scope | Broad read must not grant writing unrelated patients; clinician association/signature requirements |
| Assistant | Proxy allowlist: Today, current-visit patient page, visit clinical/workflow, narrow visit context | Particular stock/scheduling workflow via new isolated capability routes, never broad allowlist bypass | Current visit scope, lawful clinical action, no financial/owner data |
| Cashier | Finance/shift/authorized collections/expenses, minimal patient financial reference, own receipts | Specific appointments/inventory operation if redesigned with explicit permissions and redaction | Can't bypass monetary record, receipt issuer, clinical/no owner restrictions |
| Accountant | Read-only finance/reports and scoped supplier/reconciliation/commission/patient ledger | Specific financial operations if separately approved with transaction and segregation-of-duties controls | No silent collection/refund/reversal grants or clinical access |
| Non-owner admin | Existing delegated operations; central permissions/visibility owner-only. Existing legacy manager canManageUsers may edit established doctor legacy keys; policy preserved | Explicitly review legacy delegation if owner wants exclusivity, preserving account profile management | Owner proof and protected owner account unchanged; owner-only resets/backup proof/irreversible guards not delegable |

## Release evidence and limitations

- Before the patch the forced 4s poll always aborted the previous request,
  making a >4s round-trip unable to update access. The new one-current-request
  guard lets a 5.3s response settle. Independent server operations remain live
  even before the client's visual snapshot updates.
- Actual owner/two-reception/browser witness is added to the existing mandatory
  built-app rehearsal, not a substitute mock server. It uses independent
  synthetic owner proof, signed sessions, mobile direct reload only after live
  hide is proven, audited visibility and operation grants.
- Local Chromium launcher fails because its browser executable is absent;
  the component browser fixture bundled but was not executed. The real built
  browser test, PostgreSQL 18 HTTP tests and all integrated CI gates are required
  before any release. No production test or unsupported claims of full role
  coverage.
