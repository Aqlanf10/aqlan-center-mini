# Unified Users & Permissions Panel — Full Parity Matrix (`0148` + `0170`)

Single owner entry point: `/settings/users` (inside Mini's existing UI layout).

## Architectural Invariants
1. **Zero Default Drift:** Every existing role's default effective permissions remain 100% identical to pre-change behavior — zero automatic grants and zero silent revocations.
2. **Real Server Enforcement:** Every toggle is enforced on the server inside its API route(s), conjunctively with existing role bounds, patient/doctor scope, and verified owner authority.
3. **Origin Transparency:** Each capability displays whether it is `موروث من الدور` (`inherited`), `ممنوح صراحة` (`explicit_grant`), `ممنوع صراحة` (`explicit_deny`), or `خاص بالمالك`.
4. **Audit Outage Fail-Closed Governance (`0148` + `0170`):** When `audit_log` is unavailable (`55P03` / `42P01` / `PDA01`), any grant or mixed change fails closed (`503`), while pure emergency revocation commits ONLY when durable append-only evidence is written atomically into `staff_revocation_evidence` in the same transaction; failure to write evidence rolls back the entire transaction.

## 12 Newly Added Server-Enforced Capabilities (`0170` — 67 → 79 Total Delegable Keys)

| Key | Action Kind | Server Route(s) | Default Drift |
| --- | --- | --- | --- |
| `canCorrectInvoices` | `edit` | `POST /api/invoices/[id]/correct` | Zero drift |
| `canManageSupplierFinance` | `manage` | `POST /api/inventory/suppliers/finance` | Zero drift |
| `canManageLabDirectory` | `manage` | `POST/PATCH /api/laboratories`, `/api/laboratories/[id]`, `/api/laboratories/[id]/agreement` | Zero drift |
| `canManageLabServices` | `manage` | `POST/PATCH /api/lab/services`, `/api/lab/services/[id]` | Zero drift |
| `canApproveProcurement` | `approve` | `POST /api/inventory/procurement`, `/api/inventory/procurement/setup` | Zero drift |
| `canManageRadiologyRequests` | `create` | `POST /api/patients/[id]/radiology` | Zero drift |
| `canManageHrContracts` | `manage` | `POST /api/hr/contracts`, `PATCH /api/hr/contracts/[id]` | Zero drift |
| `canApproveHrLeaves` | `approve` | `PATCH /api/hr/leaves/[id]` | Zero drift |
| `canDisburseHrPayroll` | `approve` | `POST /api/hr/payroll/disburse` | Zero drift |
| `canExportAppointments` | `export` | `GET /api/export?table=appointments` | Zero drift |
| `canExportVisits` | `export` | `GET /api/export?table=visits` | Zero drift |
| `canManageSharedReportTemplates` | `manage` | `POST /api/reports/saved` (shared templates) | Zero drift |

## Automated Proof Suites
- `__tests__/staff-permissions-final-parity.test.ts` — Unit & route-level allow/deny matrix for all 12 new capabilities, zero-drift defaults, and account isolation.
- `__tests__/postgres/staff-permissions-audit-outage-and-isolation.test.ts` — PostgreSQL 18 proof of two-account isolation within the same role, audit outage fail-closed for grants/mixed writes, atomic emergency revocation evidence for both `0148` and `0170` keys, and full rollback on evidence write failure.
