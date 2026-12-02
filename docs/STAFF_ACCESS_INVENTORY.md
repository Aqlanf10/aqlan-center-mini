# Staff access inventory

The permissions panel edits individual operations on an existing account. The tables below distinguish the action a server enforces from the page that contains its controls. A person can continue to have independent duties through their existing role. The effective account policy applies to an identified operation, with its documented data scope. Hiding a button supplies no authorization.

## Bound operations and data scope

| Clinic area | Executable actions and boundaries | Other access on this release |
|---|---|---|
| Patient records | Exact file-number lookup returns the permitted identity projection. The operational workspace separately selects appointment rows, visits, waiting entries, lab orders without prices, and orthodontic case status. The appointment arrival command resolves the appointment and patient. Doctor record access follows the active patient rules, assistant access follows today's visits, and a new explicitly granted finance user can perform only the named lookup or operation. | Rich patient files, families, patient history, photos, case assignment, merge, number changes and deletions have their own readers or writers. The lookup permission cannot open all these routes. |
| Appointments, visits, waiting list | The patient workspace reads bounded projections, and the arrival writer uses the existing transition. Registration and booking use the intake workflow. The waiting workspace can separately create an entry, edit its preferences and close a waiting/offered entry. The existing patient predicate, open-state checks, and duplicate-open-need constraint still apply. New roles receive row ID and state from these writes. They receive no contact history, booking action or department-wide list. Capacity, clinical ownership, actor, date and status checks stay in the respective command. | Full department schedules, booking requests, check-in, provider blocks, patient-linked workflow and the clinical visit editor have separate consumers. The legacy schedule has unassigned rows and owned-patient rows for some doctors. |
| Clinical chart, prescriptions, documents | Separate grants authorize chart reading, prescription history, upload and document listing/bytes. The document handler resolves its stored patient association. Upload does not imply download. | Issuing a prescription requires its own grant and a valid active doctor party. Editing an orthodontic assessment requires its grant and the clinical writer’s eligibility. Dossier, signed prescription printing, referrals, ceph, orthodontic measurements, other clinical edits, consents and diagnosis retain their own checks. A projection of orthodontic case status does not give access to ceph images or measurements. |
| Labs | The patient worklist shows clinical lab orders for permitted patients. The finance workspace can separately show the lab cost price list. | Lab catalogues, order state changes, pricing updates, supplier accounting, dispatch print and service/laboratory setup use separate guards. |
| Invoices, collections, balances, receipts | The finance workspace can return a minimal patient balance, create an invoice, collect an ordinary payment with an eligible open shift, or print an authorized receipt. Own and other staff receipts have distinct permissions. Registering a print uses the stored issuing account. | Invoice cancellation is a separate verified-owner-assigned action for the permitted record. It binds the reviewed invoice impact and current revision before the cancellation command. Shift close, expense posting, payment void/refund, transfers, commission statements, supplier credit and extracts are separate. Existing transaction, party and patient constraints remain authoritative. |
| Reports and export | Revenue-summary visibility governs the revenue projection, and the CSV operation also needs its export grant. Grouping preserves currency. It does not include expense or profit rows by virtue of revenue access. | Report selection, financial versus operational report IDs, private saved reports, individual printers and the raw clinic export retain their own gates. Local browser print or CSV controls that format data already sent to the browser are display actions. |
| Inventory catalogue | GET /api/inventory supplies item names, categories, units, stock levels, reorder thresholds, active state and expiry alerts. Restricted roles newly admitted through the panel receive this explicit projection. The existing clinic-role response also includes its legacy note/creator fields. POST creates a zero-balance item. Item PATCH checks submitted fields separately for details and activation. A mixed update requires both grants. | Movement details, patient-linked consumption history, active-unit invariants, valuations and supplier accounts retain their original boundaries. An explicit list denial restricts this catalogue endpoint. Separate stock valuation, dashboard summaries and patient costing are separate authorities. |
| Purchasing | The stock receipt writer accepts the existing keyed, fingerprinted inbound purchase. It rechecks the account under the transaction lock, including before replay, and matches the original actor. The focused workflow can record quantity and unit cost with no payable. Supplier debt still requires the original front-desk purchase and money authorities. A separate read returns the last 100 **committed keyed purchases**, with item, quantity, unit and date. | Raw unpriced opening movements, consumption, returns and stock adjustments retain legacy rules. The released purchase flow commits stock on receipt. Procurement requests, purchase-order approval, receipt inspection, quarantine, settlement, and custody use the separate inventory integration and schema gate. The panel does not activate that rollout or create a second confirmation workflow. |
| Staff directory and leave | The staff picker and /hr/directory expose active HR IDs, names, job titles and departments. The API also returns whether a login exists. Leave list, detail, types, staff choices and balances use existing staff links. A new leave request uses the original overlap, balance and identity checks. Only a native administrator has all employees in these leave handlers. The other roles must match hr_staff.user_id. Assigning leave authority is reserved to the verified owner because these individual scopes vary. | HR employment/pay terms, contracts, corrections, attendance, schedule changes, payroll, reports and payroll prints keep their original data boundaries. A directory grant supplies no salary, contract, username, password or leave data. Task and message participant guards still apply. |
| Operational settings | The appointment-service catalogue and chair-count reader have one action. Creating a service, editing its details, and toggling an existing service's active status have distinct actions. The component sends only applicable fields. The handler merges a partial PATCH into the locked current row and audits the operation. | Generic settings enforce category-specific role permissions. Financial definitions, feature flags, account administration and secret-bearing integrations are separate from the booking service editor. |
| Staff access | The staff-access page and APIs edit the existing account's approved action overrides and delegation limits. Revisions, authenticated actor, verified owner, self-target and target/delegation bounds are enforced server-side. | Credential resets, role changes, clinician links, whole-clinic import/export, backups, restore, reset and integration secrets have no grant here. Existing legacy admin maintenance routes retain their released guards unless a separate owner binding is explicitly documented in that handler. |

The public display and install manifests are served at `/display-app.webmanifest` and `/manifest.webmanifest`. They contain application installation metadata. The security index counts product pages and API handlers.

The definitive grant identifiers, dependencies and Arabic scope text are in [clinic actions](../lib/staff-access-clinic.ts), [finance actions](../lib/staff-access-finance.ts), [intake actions](../lib/staff-access-intake.ts), [operations actions](../lib/staff-access-ops.ts) and the [runtime registry](../lib/staff-access-actions.ts). Exact cross-role proxy exceptions are in [staff route admission](../lib/staff-access-routes.ts). An exception admits the request to a handler which enforces the action, scope and business rules again.

## Action, page and HTTP result

These are the individual control keys. “Patient projection” means `GET /api/staff-clinic/patient?view=…&number=…` with an exact file number and a server-side patient check. The success column describes the response after authorization and domain validation. API requests without a valid staff session normally receive 401, and a denied action normally receives 403. A resource guard may return 404 to conceal a record. Invalid fields and blocked transitions may return 400, 404 or 409 even after admission. A denied print page may render as 404 or redirect.

| Action key | Operating page | Authoritative request or projection | Success |
|---|---|---|---|
| `patients.create` | `/staff/intake` | POST /api/patients, identity registration with existing duplicate-review rules | 201 |
| `patients.identity.lookup` | `/staff-clinic` | Patient projection, view=identity | 200 |
| `appointments.reschedule` | `/staff/intake` | PATCH /api/appointments/[id]?view=scheduling with current slot, scoped patient and supported new slot; capacity and nearby confirmation apply | 200 |
| `appointments.cancel` | `/staff/intake` | PATCH /api/appointments/[id]?view=scheduling, cancel one eligible booked nonclinical appointment using its current date/time | 200 |
| `appointments.create` | `/staff/intake` | POST /api/appointments, existing capacity checks | 201 |
| `appointments.patient-list` | `/staff-clinic` | Patient projection, view=appointments | 200 |
| `appointments.arrive` | `/staff-clinic` | POST /api/staff-clinic/patient or the arrive action of PATCH /api/appointments/[id] | 200 |
| `visits.patient-list` | `/staff-clinic` | Patient projection, view=visits | 200 |
| `waiting.patient-list` | `/staff-clinic` | Patient projection, view=waiting, excluding contact notes and phone history | 200 |
| `waiting.entries.create` | `/staff-clinic` | POST /api/waiting-list for the scoped patient | 201 |
| `waiting.entries.edit-preferences` | `/staff-clinic` | PATCH /api/waiting-list/[id], action=preferences, open row | 200 |
| `waiting.entries.close` | `/staff-clinic` | PATCH /api/waiting-list/[id], action=cancelled or expired, open row | 200 |
| `clinical.documents.upload` | `/staff-clinic` | Patient-scoped POST /api/patients/[id]/documents | 201 |
| `clinical.documents.view` | `/staff-clinic` | GET /api/patients/[id]/documents, GET /api/documents/[id] for stored bytes | 200 |
| `patients.tags.edit` | `/staff-clinic` | GET/PATCH /api/patients/[id]/tags: scoped selection and change using the previously read set; preserves other tags | 200 |
| `clinical.vitals.view` | `/staff-clinic` | GET /api/patients/[id]/vitals for a scoped patient. Revocation masks saved readings in combined projections. | 200 |
| `clinical.vitals.record` | `/staff-clinic` | POST /api/patients/[id]/vitals, authorized journal append and audited retry | 201 |
| `clinical.medical-history.view` | `/staff-clinic` | GET /api/patients/[id]/medical-history, subject to native patient scope and separate vitals grant | 200 |
| `clinical.medical-history.record` | `/staff-clinic` | POST /api/patients/[id]/medical-history, new version with audit, matching read authority required | 201 |
| `appointments.referrals.view` | `/staff/referrals` | GET /api/staff/referrals by exact patient file number | 200 / 201 |
| `appointments.referrals.schedule` | `/staff/referrals` | POST /api/referrals/[id]/transition, match the receiving clinician and patient appointment | 200 / 201 |
| `appointments.referrals.close` | `/staff/referrals` | PATCH /api/referrals/[id], close the scoped external referral | 200 / 201 |
| `clinical.referrals.view` | `/patients` | GET /api/patients/[id]/referrals for the admitted clinician | 200 / 201 |
| `clinical.referrals.issue` | `/patients` | POST /api/patients/[id]/referrals with a linked clinician | 200 / 201 |
| `clinical.referrals.transition` | `/patients` | POST /api/referrals/[id]/transition, enforce source and receiving clinician by step | 200 / 201 |
| `clinical.referrals.print` | `/patients` | GET /print/referral/[id], limit to scoped letter and visible alert | 200 / 201 |
| `clinical.chart.view` | `/staff-clinic` | GET /api/patients/[id]/chart and patient projection, view=chart | 200 |
| `clinical.prescriptions.view` | `/staff-clinic` | GET /api/patients/[id]/prescriptions and patient projection, view=prescriptions | 200 |
| `clinical.prescriptions.print` | `/staff-clinic` | GET /print/prescription/[id]?rx= and POST /api/print-log, saved prescription and current subject scope | 200 |
| `clinical.prescriptions.issue` | `/patients` | POST /api/prescriptions, existing eligible role and active clinician identity | 201, supported replay 200 |
| `clinical.ortho.case-status` | `/staff-clinic` | Patient projection, view=ortho | 200 |
| `clinical.ortho.assessment.edit` | `/ortho` | POST /api/ortho/[id]/assessment, clinical writer and patient checks | 201, replay 200 |
| `appointments.requests.view` | `/requests` | GET /api/booking-requests?view=workspace, clinic reception queue | 200 |
| `appointments.requests.reject` | `/requests` | PATCH /api/booking-requests/[id], reject one pending request with the queue read grant | 200 |
| `appointments.requests.confirm` | `/requests` | PATCH /api/booking-requests/[id], confirm with queue read and booking grants, new registration authority where needed | 201 |
| `ortho.presentation.create` | `/ortho` | POST /api/ortho/presentation/[patientId], case report preparation with a matching output permission | 200 |
| `ortho.report.print` | `/ortho` | POST /api/ortho/presentation/[patientId], printable PDF preview of the selected case | 200 |
| `ortho.report.export` | `/ortho` | POST /api/ortho/presentation/[patientId], PPTX output of the selected case | 200 |
| `clinical.lab.view` | `/staff-clinic` | Patient projection, view=lab, excludes prices | 200 |
| `lab.directory.view` | `/lab` | GET /api/laboratories or /api/lab/services, collection, detail and embedded worklist references | 200 |
| `lab.directory.manage` | `/settings/laboratories` | POST /api/laboratories, PATCH or DELETE /api/laboratories/[id], administrative contact and delivery data | 201 or 200 |
| `lab.services.manage` | `/settings/lab-services` | POST /api/lab/services for create/seed, PATCH or DELETE /api/lab/services/[id] | 201 or 200 |
| `finance.lab-directory-accounts.view` | `/lab` | GET /api/laboratories and existing authorized /api/finance/lab-accounting, currency and posting fields | 200 |
| `finance.lab-prices.edit` | `/settings/lab-pricing` | POST /api/lab/pricing or PUT/DELETE /api/lab/pricing/[id], scoped mutation acknowledgement | 201 or 200 |
| `lab.backlog.view` | `/executive` | GET /api/lab/backlog, clinic-wide administrative follow-up | 200 |
| `inventory.units.revise` | `/inventory/procurement/setup` | POST /api/inventory/procurement, reference.admit and reference.execute for unit.revise with trusted target identity | 200 |
| `inventory.locations.create` | `/inventory/procurement/setup` | POST /api/inventory/procurement, reference.admit and reference.execute for location.create with trusted target identity | 200 |
| `inventory.approval-policy.manage` | `/inventory/procurement/setup` | POST /api/inventory/procurement for bound policy.revise or custody.target.set from /inventory/custody | 200 or 201 |
| `inventory.supplier-invoices.cancel` | `/inventory/procurement/operations` | Supplier cancellation under reviewed amount, settlement and canonical target conditions | 200 under the opt-in command contract |
| `lab.orders.view-cost` | `/lab` | GET /api/lab?view=order-cost&id=123, amount and currency for one permitted order; unavailable order returns 404 | 200 |
| `lab.dispatch.print` | `/lab` | GET /print/lab/[id], fresh clinical read and print grant and the scoped order, without accounting fields | 200 |
| `lab.orders.create` | `/lab` | POST /api/lab?view=operations, unsent unpriced request for scoped patient and visit | 201 |
| `lab.orders.track` | `/lab` | PATCH /api/lab/[id]?view=operations, operational status/note or delivery date | 200 |
| `lab.orders.cancel-pending` | `/lab` | PATCH /api/lab/[id]?view=operations, cancel pending order | 200 |
| `lab.orders.cancel-sent` | `/lab` | PATCH /api/lab/[id]?view=operations, cancel sent order | 200 |
| `finance.expense-payees.view` | `/reports?report=expense-payees` | GET /api/reports?report=expense-payees, filtered expense report for up to 731 days | 200 |
| `finance.expense-payees.print` | `/reports?report=expense-payees` | GET /print/report?report=expense-payees, same bounded report and source data | 200 |
| `finance.expense-payees.export` | `/reports?report=expense-payees` | GET /api/reports?report=expense-payees with format=csv or format=xls and selected columns | 200 |
| `finance.patient-ledger.view` | `/staff/finance` | GET /api/patients/[id]/balance, minimum currency-separated patient balance. Legacy statements retain additional guards. | 200 |
| `finance.invoices.create` | `/staff/finance` | POST /api/invoices, scoped patient and approved source. The clinical preview retains its additional constraints. | 201, replay 200 |
| `finance.discounts.apply` | `/staff/finance` | POST /api/invoices/[id]/correct, reduced prices or an increased permitted discount in a scoped correction | 200 |
| `finance.discounts.override` | `/staff/finance` | POST /api/invoices/[id]/correct, discount exceeding the clinic limit with authority and reason | 200 |
| `finance.price-increases.apply` | `/staff/finance` | POST /api/invoices/[id]/correct, raising a scoped line price under the locked writer | 200 |
| `finance.invoices.correct` | `/staff/finance` | GET and POST /api/invoices/[id]/correct, scoped corrections with recorded reason and prior document preserved | 200 |
| `finance.invoices.mark-paid` | `/staff/finance` | GET /api/invoices/[id]?view=manual-settlement and PATCH the same invoice, open period with independent authority | 200 |
| `finance.invoices.cancel` | `/staff/finance` | GET /api/invoices/[id]?view=cancellation, PATCH /api/invoices/[id] with reviewed impact and nonblank reason | 200 |
| `finance.payments.collect` | `/staff/finance` | POST /api/payments, ordinary collection under the authenticated staff member and eligible shift | 201, supported replay 200 |
| `finance.receipts.print-own` | `/staff/finance` | GET /print/receipt/[id] and POST /api/print-log, stored issuing account matches | 200 |
| `finance.receipts.print-others` | `/staff/finance` | Same receipt print and print-log handlers, different stored issuing account | 200 |
| `finance.lab-price-list.view` | `/staff/finance` | GET /api/lab/pricing, read-only cost list | 200 |
| `finance.clinic-revenue-summary.view` | `/finance/reports` | GET /api/finance/report, projected revenue columns | 200 |
| `finance.clinic-revenue-summary.export` | `/finance/reports` | GET /api/finance/report?format=csv, with revenue-summary view | 200 CSV |
| `inventory.references.view` | `/inventory` | GET /api/inventory, catalogue and stock alerts | 200 |
| `inventory.items.create` | `/inventory` | POST /api/inventory, empty stock balance | 201 |
| `inventory.items.edit` | `/inventory` | PATCH /api/inventory/[id], descriptive fields | 200 |
| `inventory.items.set-active` | `/inventory` | PATCH /api/inventory/[id], isActive | 200 |
| `inventory.purchases.record` | `/inventory` | POST /api/inventory/[id]/movements, keyed purchase only. Supplier payable keeps the existing front-desk gate. | 201 matching receipt, including replay |
| `inventory.purchase-receipts.view` | `/inventory` | GET /api/inventory/purchase-receipts, last 100 committed keyed stock receipts. Admins inherit this cross-item view. Reception and other staff require an individual grant. | 200 |
| `hr.directory.view` | `/hr/directory` | GET /api/hr/directory, restricted active staff picker | 200 |
| `hr.leaves.view` | `/hr/leaves` | GET /api/hr/leaves, /api/hr/leaves/[id], /api/hr/leaves/balances, existing employee scope | 200 |
| `patients.history.view` | `/staff/history` | GET /api/patients/[id]/legacy-treatments, historical documents and onboarding, per-patient scope and separate amount access | 200 |
| `finance.legacy.record` | `/staff/history` | POST /api/patients/[id]/legacy-treatments/preview or legacy-treatments, POST/PATCH legacy-balance-arrangement, subject to separate plan and debt controls | 200 or 201 |
| `finance.legacy.void` | `/staff/history` | GET/POST /api/patients/[id]/legacy-treatments/[id]/void, scoped preview and audited reversal | 200 |
| `patients.history.record` | `/staff/history` | POST /api/patients/[id]/historical-documents/preview or historical-documents, preserving author and per-patient rules | 200 or 201 |
| `patients.history.correct` | `/staff/history` | POST /api/patients/[id]/historical-documents/[id]/correct, versioned facts and independent price checks | 200 |
| `finance.opening-balances.manage` | `/staff/history` | POST /api/patients/[id]/historical-documents/[id]/correct or legacy-treatments/[id]/void only when the underlying action also passes | 200 |
| `tasks.view` | `/hr/tasks` | GET /api/tasks and /api/tasks/[id], visible task list and detail | 200 |
| `tasks.create` | `/hr/tasks` | POST /api/tasks, ordinary scoped creation | 200 or 201 |
| `tasks.work` | `/hr/tasks` | PATCH /api/tasks/[id] for progress or POST /api/tasks/[id]/comments and checklist, within assigned work | 200 or 201 |
| `tasks.manage` | `/hr/tasks` | PATCH /api/tasks/[id], title, description, priority or due date | 200 |
| `tasks.assign` | `/hr/tasks` | POST /api/tasks or PATCH /api/tasks/[id], assign within existing staff directory rights | 201 or 200 |
| `tasks.links.manage` | `/hr/tasks` | POST/DELETE /api/tasks/[id]/links, each reference separately authorized | 200 or 201 |
| `tasks.cancel` | `/hr/tasks` | PATCH /api/tasks/[id], cancellation guarded in the writer | 200 |
| `tasks.print` | `/hr/tasks` | GET /print/hr/tasks, scoped print list | 200 |
| `hr.leaves.approve` | `/hr/leaves` | PATCH /api/hr/leaves/[id], authorized decision with subject, attachments, balance and attendance checks | 200 |
| `hr.leaves.request` | `/hr/leaves` | POST /api/hr/leaves, new request within employee scope | 201 |
| `settings.appointment-services.view` | `/settings/appointment-services` | GET /api/settings/appointment-services, service catalogue and chair count | 200 |
| `settings.appointment-services.create` | `/settings/appointment-services` | POST /api/settings/appointment-services | 201 |
| `settings.appointment-services.edit` | `/settings/appointment-services` | PATCH /api/settings/appointment-services/[id], service details | 200 |
| `settings.appointment-services.set-active` | `/settings/appointment-services` | PATCH /api/settings/appointment-services/[id], isActive | 200 |

Two defaults warrant explicit review. The old chart endpoint inherited reception's broad patient-administration predicate. The new chart reader requires an explicit grant for reception and preserves normal demographic access. The invoice cancellation action requires an explicit assignment by the verified owner even for existing administrators. The handler checks the patient's scope and blocks non-open invoices, a locked period, settlement or accounting links, and unsupported document relationships. The existing receipt-allocation calculation also blocks cancellation of an invoice to which patient-level cash was applied, including settlement without an explicit invoice link. Prior approved pay and commission evidence is checked before changing the receivable. The staff editor cannot delegate the authority to grant cancellation to another manager.

### Procurement and custody operations

| Action | Page | Enforcing operation | Success |
|---|---|---|---|
| `finance.suppliers.view` | `/inventory/procurement/operations` | GET /api/inventory/procurement?view=workbench | 200 scoped projection |
| `inventory.requests.view` | `/inventory/procurement` | GET /api/inventory/procurement | 200 scoped projection |
| `inventory.requests.create` | `/inventory/procurement` | POST /api/inventory/procurement, request.submit, request.revise | 201 (approval 200), authenticated transaction |
| `inventory.requests.approve` | `/inventory/procurement/review` | POST /api/inventory/procurement, request.approve | 201 (approval 200), authenticated transaction |
| `inventory.orders.view` | `/inventory/procurement/operations` | GET /api/inventory/procurement?view=workbench | 200 scoped projection |
| `inventory.orders.manage` | `/inventory/procurement/operations` | POST /api/inventory/procurement, order.issue, order.amend | 201 (approval 200), authenticated transaction |
| `inventory.receipts.post` | `/inventory/procurement/operations` | POST /api/inventory/procurement, receipt.post | 201 (approval 200), authenticated transaction |
| `inventory.quarantine.resolve` | `/inventory/procurement/operations` | POST /api/inventory/procurement, quarantine.resolve | 201 (approval 200), authenticated transaction |
| `inventory.supplier-invoices.record` | `/inventory/procurement/operations` | POST /api/inventory/procurement, invoice.match | 201 (approval 200), authenticated transaction |
| `inventory.custody.view` | `/inventory/custody` | GET /api/inventory/procurement?view=custody | 200 scoped projection |
| `inventory.custody.dispatch` | `/inventory/custody` | POST /api/inventory/procurement, custody.dispatch | 201 (approval 200), authenticated transaction |
| `inventory.custody.acknowledge` | `/inventory/custody` | POST /api/inventory/procurement, custody.acknowledge | 201 (approval 200), authenticated transaction |
| `inventory.custody.use` | `/inventory/custody` | POST /api/inventory/procurement, custody.consume, custody.return_to_store | 201 (approval 200), authenticated transaction |
| `inventory.custody.review-variance` | `/inventory/custody` | POST /api/inventory/procurement to independently approve an investigated cause or reopen its recorded decision | 201 |
| `inventory.custody.stocktake` | `/inventory/custody` | POST /api/inventory/procurement, custody.stocktake, custody.close_package | 201 (approval 200), authenticated transaction |
| `inventory.custody.approve-waste` | `/inventory/custody` | POST /api/inventory/procurement, custody.approve_waste | 201 (approval 200), authenticated transaction |
| `inventory.custody.settlement.propose` | `/inventory/custody` | POST /api/inventory/procurement, custody.propose_settlement | 201 (approval 200), authenticated transaction |
| `inventory.custody.settlement.object` | `/inventory/custody` | POST /api/inventory/procurement, custody.object_settlement | 201 (approval 200), authenticated transaction |
| `inventory.reconcile` | `/inventory/custody` | POST /api/inventory/procurement, legacy.reconcile | 201 (approval 200), authenticated transaction |
| `inventory.costs.view` | `/inventory/review` | GET /api/inventory/value; also filters priced fields in other inventory responses | 200 scoped projection |

## Ownership, legacy settings and print boundaries

The legacy `admin` role and the externally verified owner have different meanings. An old administrator with the historical permission to download a full backup does not establish an owner binding. No owner credential, clinic patient row, staff identifier or test secret belongs in this map. The staff editor cannot assign an account a role, an HR identity, a doctor party, or a global backup or reset grant.

The generic HTTP matrix documents maximum historical candidate roles per method. Its values are insufficient to authorize an individual: the proxy restricts cashiers, accountants and assistants, and applies extra reception exclusions. The resource handler may then verify active identity, exact patient/doctor/employee or receipt issuer, a finance/doctor flag, report ID, status transition, form field or transaction. Specific examples include the following.

- Legacy reception can operate on patient registrations and bookings where its actual route allows it. Its demographic or clinical toggle display alone cannot establish that every route consults that toggle. The employee and patient-specific workspaces recheck the bound operations.
- HR printers for staff, contracts and payroll require `canManageStaff`. The task printer permits the employee's own tasks and grants team scope only through `canAssignTasks`. A payroll or contract print reads separately from the directory.
- The legacy ceph and lab printers require physician/administrator roles and patient access. Prescription and referral printing check responsible clinical access. Dossier financial fields require a separate patient-payments check. Report printing rechecks the specific report and applies the role projection. Receipt prints and their log resolve issuer. Statements, family statements, shift, supplier, voucher and commission prints have their own resource checks.
- `/settings/export` requests the admin-guarded `/api/export`. Full backups, documents backups, restore and reset have their own endpoints. The daily clinic report, financial/report modals and inventory valuation/procurement print views also have client-side print or export controls. Once a permitted reader has a rendered page, native browser print and save remain available to that person.
- Orthodontic case presentations use the separately authorized server export endpoint listed below. It checks the selected patient, case and media, then records the export audit before returning presentation data or a file. The printable format returns a verified deck for browser printing.
- The procurement endpoint first checks `inventoryIntegrationEnabled()` and returns 503 when disabled. If explicitly enabled under its own deployment decision, the command, actor, schema and document version are then checked in the procurement/custody stores. Conditional availability is different from a staff permission. Backup command endpoints whose GET handlers return 405 do not expose backup data through those methods.
- The patient portal, public check-in/booking/display feeds, webhooks, internal jobs and shared message media each have their own authentication or restricted response mechanism. Staff grants do not substitute for patient sessions, provider signatures, internal job credentials or message membership.

## Page and API index

The index covers the 255 API paths and 93 pages on staging at `456747b3d1eb6a1c7947a43823bfd0bcc6e074d9`, plus the staff-access surfaces listed separately. It records files, HTTP verbs, published matrix candidate roles, and the operative authorization boundary. Inherited HEAD follows GET. OPTIONS advertises registered methods. A registered method can return a narrower result, 403, 404, 405 or 503. The server implementation linked on each row contains the resource checks.

Roles in this table use A for admin, R for reception, D for doctor, S for assistant, C for cashier, and F for accountant. “Legacy” retains the applicable guards from the published release. “Bound” applies only to the indicated methods and operations. “No panel grant” includes administrative operations which remain held by their actual legacy policy. The page index distinguishes browser shells from data authorization and covers all print routes individually.

### Page paths

| Page | Admission or data boundary |
|---|---|
| [`/`](../app/page.tsx) | Legacy page and scoped data readers |
| [`/account`](../app/account/page.tsx) | Current signed account only |
| [`/appointments`](../app/appointments/page.tsx) | Legacy page and scoped data readers |
| [`/book`](../app/book/page.tsx) | Public shell or separate portal/setup path |
| [`/ceph/[id]`](../app/ceph/[id]/page.tsx) | Legacy page and scoped data readers |
| [`/ceph/compare`](../app/ceph/compare/page.tsx) | Legacy page and scoped data readers |
| [`/checkin`](../app/checkin/page.tsx) | Public shell or separate portal/setup path |
| [`/display`](../app/display/page.tsx) | Public calling screen. The proxy selects its no-store layout, which sends only the clinic name and excludes the staff session and menus |
| [`/executive`](../app/executive/page.tsx) | Legacy page and scoped data readers |
| [`/finance`](../app/finance/page.tsx) | Legacy page and scoped data readers |
| [`/finance/accounting`](../app/finance/accounting/page.tsx) | Legacy page and scoped data readers |
| [`/finance/commissions`](../app/finance/commissions/page.tsx) | Legacy page and scoped data readers |
| [`/finance/debts`](../app/finance/debts/page.tsx) | Legacy page and scoped data readers |
| [`/finance/expense-categories`](../app/finance/expense-categories/page.tsx) | Legacy page and scoped data readers |
| [`/finance/fx`](../app/finance/fx/page.tsx) | Legacy page and scoped data readers |
| [`/finance/lab-accounting`](../app/finance/lab-accounting/page.tsx) | Legacy page and scoped data readers |
| [`/finance/opening`](../app/finance/opening/page.tsx) | Legacy page and scoped data readers |
| [`/finance/parties`](../app/finance/parties/page.tsx) | Legacy page and scoped data readers |
| [`/finance/parties/[id]`](../app/finance/parties/[id]/page.tsx) | Legacy page and scoped data readers |
| [`/finance/plans`](../app/finance/plans/page.tsx) | Legacy page and scoped data readers |
| [`/finance/reconciliation`](../app/finance/reconciliation/page.tsx) | Legacy page and scoped data readers |
| [`/finance/reports`](../app/finance/reports/page.tsx) | Revenue summary/CSV separately authorized |
| [`/finance/services`](../app/finance/services/page.tsx) | Legacy page and scoped data readers |
| [`/finance/settings/lab-accounting`](../app/finance/settings/lab-accounting/page.tsx) | Legacy page and scoped data readers |
| [`/hr`](../app/hr/page.tsx) | Legacy HR tab access; leave queries also check per-user grant |
| [`/hr/tasks`](../app/hr/tasks/page.tsx) | Individual task panel using current task and assignee scope |
| [`/hr/directory`](../app/hr/directory/page.tsx) | Directory grant |
| [`/hr/leaves`](../app/hr/leaves/page.tsx) | Leave view and optional scoped request |
| [`/inventory`](../app/inventory/page.tsx) | Inventory catalogue and optional item/purchase actions |
| [`/inventory/custody`](../app/inventory/custody/page.tsx) | Inventory integration and schema gate |
| [`/inventory/procurement`](../app/inventory/procurement/page.tsx) | Inventory integration and schema gate |
| [`/inventory/procurement/operations`](../app/inventory/procurement/operations/page.tsx) | Inventory integration and schema gate |
| [`/inventory/procurement/review`](../app/inventory/procurement/review/page.tsx) | Inventory integration and schema gate |
| [`/inventory/procurement/setup`](../app/inventory/procurement/setup/page.tsx) | Integration flag and inventory.references.view, source observation, independently bound reference writes |
| [`/inventory/review`](../app/inventory/review/page.tsx) | Valuation and print, legacy admin data |
| [`/lab`](../app/lab/page.tsx) | Legacy page and scoped data readers |
| [`/login`](../app/login/page.tsx) | Public shell or separate portal/setup path |
| [`/messages`](../app/messages/page.tsx) | Legacy page and scoped data readers |
| [`/my-work`](../app/my-work/page.tsx) | Legacy page and scoped data readers |
| [`/ortho`](../app/ortho/page.tsx) | Legacy page and scoped data readers |
| [`/patients`](../app/patients/page.tsx) | Legacy page and scoped data readers |
| [`/patients/[id]`](../app/patients/[id]/page.tsx) | Patient scope and tab-specific readers. The orthodontic workspace evaluates permissions for the selected patient and case. |
| [`/portal`](../app/portal/page.tsx) | Public shell or separate portal/setup path |
| [`/print/card/[id]`](../app/print/card/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/ceph-compare`](../app/print/ceph-compare/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/ceph/[id]`](../app/print/ceph/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/commission-statement/[id]`](../app/print/commission-statement/[id]/page.tsx) | Doctor commission statement authority |
| [`/print/consent/[id]`](../app/print/consent/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/dossier/[id]`](../app/print/dossier/[id]/page.tsx) | Doctor or admin, patient scope and separate finance projection |
| [`/print/family-statement/[id]`](../app/print/family-statement/[id]/page.tsx) | Family account projection and money permission |
| [`/print/hr/contracts/[id]`](../app/print/hr/contracts/[id]/page.tsx) | Admin employment / payroll print |
| [`/print/hr/payroll/[id]`](../app/print/hr/payroll/[id]/page.tsx) | Admin employment / payroll print |
| [`/print/hr/staff`](../app/print/hr/staff/page.tsx) | Admin employment / payroll print |
| [`/print/hr/tasks`](../app/print/hr/tasks/page.tsx) | Team or personal task scope |
| [`/print/invoice/[id]`](../app/print/invoice/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/lab/[id]`](../app/print/lab/[id]/page.tsx) | Clinician role plus linked patient |
| [`/print/party/[id]`](../app/print/party/[id]/page.tsx) | Party and supplier-finance authorization |
| [`/print/patient-card/[id]`](../app/print/patient-card/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/plan/[id]`](../app/print/plan/[id]/page.tsx) | Money role, treatment plan context |
| [`/print/post-op/[id]`](../app/print/post-op/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/prescription/[id]`](../app/print/prescription/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/receipt/[id]`](../app/print/receipt/[id]/page.tsx) | Receipt and issuing account |
| [`/print/referral/[id]`](../app/print/referral/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/report`](../app/print/report/page.tsx) | Report ID authorization and projected result |
| [`/print/shift/[id]`](../app/print/shift/[id]/page.tsx) | Shift print authorization |
| [`/print/statement/[id]`](../app/print/statement/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/print/voucher/[id]`](../app/print/voucher/[id]/page.tsx) | Expense voucher authority and record check |
| [`/print/walkout/[id]`](../app/print/walkout/[id]/page.tsx) | Legacy server print, record/role checks in linked page |
| [`/recall`](../app/recall/page.tsx) | Legacy page and scoped data readers |
| [`/report`](../app/report/page.tsx) | Legacy page and scoped data readers |
| [`/reports`](../app/reports/page.tsx) | Unified report IDs are role-scoped. Accountants require viewReports, with viewCommissions additionally required for commission reports |
| [`/reports/daily-clinic`](../app/reports/daily-clinic/page.tsx) | Legacy page and scoped data readers |
| [`/requests`](../app/requests/page.tsx) | Staff queue visibility, confirmation and rejection |
| [`/settings`](../app/settings/page.tsx) | Legacy page and scoped data readers |
| [`/settings/staff-access`](../app/settings/staff-access/page.tsx) | Redirect to the same central staff editor |
| [`/settings/patient-numbering`](../app/settings/patient-numbering/page.tsx) | Published numbering authority, current series, next number and eligibility |
| [`/settings/ai`](../app/settings/ai/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/appointment-services`](../app/settings/appointment-services/page.tsx) | Service catalogue and optional create, details, activation |
| [`/settings/audit`](../app/settings/audit/page.tsx) | Legacy page and scoped data readers |
| [`/settings/backup`](../app/settings/backup/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/export`](../app/settings/export/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/finance-expenses`](../app/settings/finance-expenses/page.tsx) | Legacy page and scoped data readers |
| [`/settings/history`](../app/settings/history/page.tsx) | Legacy page and scoped data readers |
| [`/settings/import`](../app/settings/import/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/lab-pricing`](../app/settings/lab-pricing/page.tsx) | Legacy page and scoped data readers |
| [`/settings/lab-services`](../app/settings/lab-services/page.tsx) | Legacy page and scoped data readers |
| [`/settings/laboratories`](../app/settings/laboratories/page.tsx) | Legacy page and scoped data readers |
| [`/settings/laboratories/services`](../app/settings/laboratories/services/page.tsx) | Legacy page and scoped data readers |
| [`/settings/material-rates`](../app/settings/material-rates/page.tsx) | Legacy page and scoped data readers |
| [`/settings/messaging`](../app/settings/messaging/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/plan-templates`](../app/settings/plan-templates/page.tsx) | Legacy page and scoped data readers |
| [`/settings/readiness`](../app/settings/readiness/page.tsx) | Legacy page and scoped data readers |
| [`/settings/reset`](../app/settings/reset/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/settings/service-materials`](../app/settings/service-materials/page.tsx) | Legacy page and scoped data readers |
| [`/settings/users`](../app/settings/users/page.tsx) | Administrative shell, no panel maintenance grant |
| [`/setup`](../app/setup/page.tsx) | Public shell or separate portal/setup path |
| [`/staff-access`](../app/staff-access/page.tsx) | Owner or bounded delegated editor |
| [`/staff/referrals`](../app/staff/referrals/page.tsx) | Scoped operational follow-up |
| [`/staff-clinic`](../app/staff-clinic/page.tsx) | Granted patient-specific operations |
| [`/staff/history`](../app/staff/history/page.tsx) | Individual historical read/write rights and fresh patient scope |
| [`/staff/finance`](../app/staff/finance/page.tsx) | Granted finance operations |
| [`/staff/intake`](../app/staff/intake/page.tsx) | Granted registration and booking operations |
| [`/visits/[id]`](../app/visits/[id]/page.tsx) | Legacy page and scoped data readers |
| [`/visits/[id]/clinical`](../app/visits/[id]/clinical/page.tsx) | Legacy page and scoped data readers |
| [`/waiting-list`](../app/waiting-list/page.tsx) | Legacy page and scoped data readers |

### API paths

| Handler | Published matrix role envelope by HTTP verb | Bound operation or other boundary |
|---|---|---|
| [`/api/accounting`](../app/api/accounting/route.ts) | GET A F / POST A | Legacy |
| [`/api/ai/chat`](../app/api/ai/chat/route.ts) | POST A R D | Legacy |
| [`/api/ai/confirmation`](../app/api/ai/confirmation/route.ts) | POST A R D | Legacy |
| [`/api/appointments`](../app/api/appointments/route.ts) | GET A R D / POST A R D | POST booking operation |
| [`/api/appointments/[id]`](../app/api/appointments/[id]/route.ts) | PATCH A R D / DELETE A | PATCH arrival only, other transitions retain their own checks |
| [`/api/appointments/availability`](../app/api/appointments/availability/route.ts) | GET A R D | Legacy |
| [`/api/appointments/mine`](../app/api/appointments/mine/route.ts) | GET A D | Legacy |
| [`/api/audit`](../app/api/audit/route.ts) | GET A | Legacy |
| [`/api/auth/login`](../app/api/auth/login/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/auth/logout`](../app/api/auth/logout/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/auth/me`](../app/api/auth/me/route.ts) | GET public | Separate session, restricted public projection or service credential per method |
| [`/api/auth/password`](../app/api/auth/password/route.ts) | POST A R D S C F | Legacy |
| [`/api/auth/setup`](../app/api/auth/setup/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/backup`](../app/api/backup/route.ts) | GET A | No panel grant; retain administrative / command guard |
| [`/api/backup/documents`](../app/api/backup/documents/route.ts) | GET A | No panel grant; retain administrative / command guard |
| [`/api/backup/full`](../app/api/backup/full/route.ts) | GET A | No panel grant; retain administrative / command guard |
| [`/api/book`](../app/api/book/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/booking-requests`](../app/api/booking-requests/route.ts) | GET A R | Individual queue read |
| [`/api/booking-requests/[id]`](../app/api/booking-requests/[id]/route.ts) | PATCH A R | Confirm or reject a pending request under its own grant |
| [`/api/branding/login-photo`](../app/api/branding/login-photo/route.ts) | GET public | Separate session, restricted public projection or service credential per method |
| [`/api/cases/[id]`](../app/api/cases/[id]/route.ts) | PATCH A R D | Legacy |
| [`/api/ceph-reference-sets`](../app/api/ceph-reference-sets/route.ts) | GET A R D | Legacy |
| [`/api/ceph/[id]`](../app/api/ceph/[id]/route.ts) | GET A R D / PATCH A R D / DELETE A R D | Legacy |
| [`/api/ceph/[id]/ai-analyze`](../app/api/ceph/[id]/ai-analyze/route.ts) | POST A R D | Legacy |
| [`/api/ceph/[id]/complete`](../app/api/ceph/[id]/complete/route.ts) | POST A R D | Legacy |
| [`/api/ceph/[id]/duplicate`](../app/api/ceph/[id]/duplicate/route.ts) | POST A R D | Legacy |
| [`/api/ceph/compare`](../app/api/ceph/compare/route.ts) | GET A D | Legacy |
| [`/api/ceph/superimpose`](../app/api/ceph/superimpose/route.ts) | GET A D | Legacy |
| [`/api/checkin`](../app/api/checkin/route.ts) | GET public / POST portal | Separate session, restricted public projection or service credential per method |
| [`/api/display`](../app/api/display/route.ts) | GET public | Separate session, restricted public projection or service credential per method |
| [`/api/display/notice`](../app/api/display/notice/route.ts) | GET A R D / PATCH A R D | Legacy |
| [`/api/documents/[id]`](../app/api/documents/[id]/route.ts) | GET A R D / DELETE A | GET bytes |
| [`/api/executive`](../app/api/executive/route.ts) | GET A D | Legacy |
| [`/api/executive/operations`](../app/api/executive/operations/route.ts) | GET A | Legacy |
| [`/api/executive/pulse`](../app/api/executive/pulse/route.ts) | GET A | Legacy |
| [`/api/expense-attachments/[id]`](../app/api/expense-attachments/[id]/route.ts) | GET A R C F | Legacy |
| [`/api/expenses`](../app/api/expenses/route.ts) | GET A R D C F / POST A R C / DELETE A | Legacy |
| [`/api/expenses/[id]/attachments`](../app/api/expenses/[id]/attachments/route.ts) | GET A R C F / POST A R C | Legacy |
| [`/api/expenses/quote`](../app/api/expenses/quote/route.ts) | POST A R C | Legacy |
| [`/api/export`](../app/api/export/route.ts) | GET A | No panel grant; retain administrative / command guard |
| [`/api/families`](../app/api/families/route.ts) | GET A R / POST A R | Legacy |
| [`/api/families/[id]`](../app/api/families/[id]/route.ts) | GET A R D / PATCH A R | Legacy |
| [`/api/families/[id]/guarantor`](../app/api/families/[id]/guarantor/route.ts) | PUT A R | Legacy |
| [`/api/families/[id]/members`](../app/api/families/[id]/members/route.ts) | POST A R | Legacy |
| [`/api/families/[id]/members/[patientId]`](../app/api/families/[id]/members/[patientId]/route.ts) | DELETE A R | Legacy |
| [`/api/finance/commission-overrides`](../app/api/finance/commission-overrides/route.ts) | GET A / POST A | Legacy |
| [`/api/finance/commissions`](../app/api/finance/commissions/route.ts) | GET A D F | Legacy |
| [`/api/finance/debts`](../app/api/finance/debts/route.ts) | GET A R C F | Legacy |
| [`/api/finance/expense-categories`](../app/api/finance/expense-categories/route.ts) | GET A R D C F / POST A / PATCH A / DELETE A | Legacy |
| [`/api/finance/fx`](../app/api/finance/fx/route.ts) | GET A F / POST A | Legacy |
| [`/api/finance/lab-accounting`](../app/api/finance/lab-accounting/route.ts) | GET A F / PATCH A | Legacy |
| [`/api/finance/lab-reconciliation`](../app/api/finance/lab-reconciliation/route.ts) | GET A F / POST A | Legacy |
| [`/api/finance/reconciliation`](../app/api/finance/reconciliation/route.ts) | GET A F | Legacy |
| [`/api/finance/report`](../app/api/finance/report/route.ts) | GET A D F | GET revenue projection and scoped CSV |
| [`/api/health`](../app/api/health/route.ts) | GET public | Separate session, restricted public projection or service credential per method |
| [`/api/hr/attendance`](../app/api/hr/attendance/route.ts) | GET A R / POST A R | Legacy |
| [`/api/hr/attendance/corrections`](../app/api/hr/attendance/corrections/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/contracts`](../app/api/hr/contracts/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/contracts/[id]`](../app/api/hr/contracts/[id]/route.ts) | GET A / PATCH A / POST A | Legacy |
| [`/api/hr/directory`](../app/api/hr/directory/route.ts) | GET A R | GET active staff picker |
| [`/api/hr/identity-preview`](../app/api/hr/identity-preview/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/leaves`](../app/api/hr/leaves/route.ts) | GET A R D / POST A R D | GET self/all, POST request |
| [`/api/hr/leaves/[id]`](../app/api/hr/leaves/[id]/route.ts) | GET A R D / PATCH A | GET detail |
| [`/api/hr/leaves/balances`](../app/api/hr/leaves/balances/route.ts) | GET A R D / POST A | GET balance |
| [`/api/hr/payroll/disburse`](../app/api/hr/payroll/disburse/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/payroll/history-preview`](../app/api/hr/payroll/history-preview/route.ts) | GET A | Legacy |
| [`/api/hr/payroll/periods`](../app/api/hr/payroll/periods/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/payroll/runs`](../app/api/hr/payroll/runs/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/reports`](../app/api/hr/reports/route.ts) | GET A | Legacy |
| [`/api/hr/schedules`](../app/api/hr/schedules/route.ts) | GET A R / POST A | Legacy |
| [`/api/hr/schedules/[id]`](../app/api/hr/schedules/[id]/route.ts) | GET A R / PATCH A | Legacy |
| [`/api/hr/settings`](../app/api/hr/settings/route.ts) | GET A / PATCH A | Legacy |
| [`/api/hr/settings/history`](../app/api/hr/settings/history/route.ts) | GET A | Legacy |
| [`/api/hr/staff`](../app/api/hr/staff/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/staff/[id]`](../app/api/hr/staff/[id]/route.ts) | GET A / PATCH A | Legacy |
| [`/api/hr/staff/[id]/history`](../app/api/hr/staff/[id]/history/route.ts) | GET A / POST A | Legacy |
| [`/api/hr/staff/[id]/schedule-history`](../app/api/hr/staff/[id]/schedule-history/route.ts) | GET A / POST A | Legacy |
| [`/api/internal/backup/run`](../app/api/internal/backup/run/route.ts) | POST internal | Separate session, restricted public projection or service credential per method |
| [`/api/internal/reminders/run`](../app/api/internal/reminders/run/route.ts) | POST internal | Separate session, restricted public projection or service credential per method |
| [`/api/inventory`](../app/api/inventory/route.ts) | GET A R D / POST A R | GET catalogue / POST create |
| [`/api/inventory/[id]`](../app/api/inventory/[id]/route.ts) | GET A R D / PATCH A R | PATCH details, active state |
| [`/api/inventory/[id]/movements`](../app/api/inventory/[id]/movements/route.ts) | POST A R D | POST keyed purchase only |
| [`/api/inventory/patient-cost`](../app/api/inventory/patient-cost/route.ts) | GET A R D | Legacy |
| [`/api/inventory/procurement`](../app/api/inventory/procurement/route.ts) | GET A R D / POST A R D | Held under inventory integration and schema decision |
| [`/api/inventory/purchase-receipts`](../app/api/inventory/purchase-receipts/route.ts) | GET · new | GET posted purchase list |
| [`/api/inventory/value`](../app/api/inventory/value/route.ts) | GET A | Legacy |
| [`/api/invoices`](../app/api/invoices/route.ts) | GET A R C F / POST A R | POST issue |
| [`/api/invoices/[id]`](../app/api/invoices/[id]/route.ts) | GET A R C F / PATCH A R | GET cancellation impact, PATCH reviewed cancellation. Other actions retain separate guards. |
| [`/api/invoices/[id]/correct`](../app/api/invoices/[id]/correct/route.ts) | GET A / POST A | Legacy |
| [`/api/invoices/clinical-preview`](../app/api/invoices/clinical-preview/route.ts) | POST A R | POST preview, existing additional role/resource checks |
| [`/api/lab`](../app/api/lab/route.ts) | GET A R D / POST A R D | POST operational unpriced order; original clinical/data checks otherwise |
| [`/api/lab/[id]`](../app/api/lab/[id]/route.ts) | PATCH A R D / DELETE A | PATCH operations tracking and permitted cancellation. DELETE remains a legacy admin action. |
| [`/api/lab/backlog`](../app/api/lab/backlog/route.ts) | GET A | Legacy |
| [`/api/lab/pricing`](../app/api/lab/pricing/route.ts) | GET A R D / POST A | GET cost list |
| [`/api/lab/pricing/[id]`](../app/api/lab/pricing/[id]/route.ts) | PUT A / DELETE A | Legacy |
| [`/api/lab/services`](../app/api/lab/services/route.ts) | GET A R D / POST A | Legacy |
| [`/api/lab/services/[id]`](../app/api/lab/services/[id]/route.ts) | GET A R D / PATCH A / DELETE A | Legacy |
| [`/api/laboratories`](../app/api/laboratories/route.ts) | GET A R D / POST A | Legacy |
| [`/api/laboratories/[id]`](../app/api/laboratories/[id]/route.ts) | GET A R D / PATCH A / DELETE A | Legacy |
| [`/api/messages`](../app/api/messages/route.ts) | GET A R D / POST A R D / PATCH A R D / DELETE A R D | Legacy |
| [`/api/messages/file/[id]`](../app/api/messages/file/[id]/route.ts) | GET shared-media | Separate session, restricted public projection or service credential per method |
| [`/api/messages/outbound`](../app/api/messages/outbound/route.ts) | GET A R / POST A R | Legacy |
| [`/api/messages/voice/[id]`](../app/api/messages/voice/[id]/route.ts) | GET shared-media | Separate session, restricted public projection or service credential per method |
| [`/api/opening-balances`](../app/api/opening-balances/route.ts) | GET A F / POST A R / DELETE A | Legacy |
| [`/api/opening-balances/access`](../app/api/opening-balances/access/route.ts) | GET A R D | Legacy |
| [`/api/ortho`](../app/api/ortho/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/ortho/[id]`](../app/api/ortho/[id]/route.ts) | GET A R D / POST A R D / PATCH A R D | Legacy |
| [`/api/ortho/[id]/assessment`](../app/api/ortho/[id]/assessment/route.ts) | GET A R D / POST A D | POST assessment with clinical writer eligibility |
| [`/api/ortho/[id]/return-booking`](../app/api/ortho/[id]/return-booking/route.ts) | GET A R D | Legacy |
| [`/api/ortho/[id]/strategy`](../app/api/ortho/[id]/strategy/route.ts) | GET A R D / POST A D | Legacy |
| [`/api/ortho/adjustments/[id]/billing-decision`](../app/api/ortho/adjustments/[id]/billing-decision/route.ts) | POST A R D | Legacy |
| [`/api/ortho/baseline`](../app/api/ortho/baseline/route.ts) | POST A D | Legacy |
| [`/api/ortho/billing-decisions`](../app/api/ortho/billing-decisions/route.ts) | GET A R D | Legacy |
| [`/api/ortho/followups`](../app/api/ortho/followups/route.ts) | GET A R D | Legacy |
| [`/api/ortho/my-permissions`](../app/api/ortho/my-permissions/route.ts) | GET A D | Returns the current user’s effective orthodontic sections, fields and permissions for a patient and optional case. |
| [`/api/ortho/presentation/[patientId]`](../app/api/ortho/presentation/[patientId]/route.ts) | POST A D | Case presentation requires `presentation.create` and `reports.print` for a printable deck or `reports.export` for PPTX. Selected photos require additional media permission. |
| [`/api/ortho/workspace/[patientId]`](../app/api/ortho/workspace/[patientId]/route.ts) | GET A D / PUT A D | GET needs `records.read`. PUT requires `records.edit` or `records.blind_create`. The writer also checks editable fields, approvals and revision. |
| [`/api/parties`](../app/api/parties/route.ts) | GET A R D C F / POST A | Legacy |
| [`/api/parties/[id]`](../app/api/parties/[id]/route.ts) | PATCH A | Legacy |
| [`/api/party-openings`](../app/api/party-openings/route.ts) | GET A / POST A / PATCH A | Legacy |
| [`/api/patients`](../app/api/patients/route.ts) | GET A R D C F / POST A R D | POST patient registration |
| [`/api/patients/[id]`](../app/api/patients/[id]/route.ts) | GET A R D S / PATCH A R D / DELETE A | Legacy |
| [`/api/patients/[id]/arrival-panel`](../app/api/patients/[id]/arrival-panel/route.ts) | GET A R D C | Legacy |
| [`/api/patients/[id]/balance`](../app/api/patients/[id]/balance/route.ts) | GET · new | GET minimum patient balance by currency |
| [`/api/patients/[id]/cases`](../app/api/patients/[id]/cases/route.ts) | GET A R D / POST A D | Legacy |
| [`/api/patients/[id]/ceph`](../app/api/patients/[id]/ceph/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/patients/[id]/tags`](../app/api/patients/[id]/tags/route.ts) | GET / PATCH | Administrative tags for one patient, previous selection required to write |
| [`/api/patients/[id]/chart`](../app/api/patients/[id]/chart/route.ts) | GET A R D / POST A D | GET chart |
| [`/api/patients/[id]/clinical-context`](../app/api/patients/[id]/clinical-context/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/contact`](../app/api/patients/[id]/contact/route.ts) | GET A R D / POST A R | Legacy |
| [`/api/patients/[id]/debt-repayments`](../app/api/patients/[id]/debt-repayments/route.ts) | GET A R / POST A R | Legacy |
| [`/api/patients/[id]/debt-repayments/[arrangementId]/collect`](../app/api/patients/[id]/debt-repayments/[arrangementId]/collect/route.ts) | POST A R | Legacy |
| [`/api/patients/[id]/diagnoses`](../app/api/patients/[id]/diagnoses/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/patients/[id]/documents`](../app/api/patients/[id]/documents/route.ts) | GET A R D / POST A R D | GET list / POST upload. An edited photo with a parent document also requires administrator or doctor status, access to the patient’s images, and validated document associations. |
| [`/api/patients/[id]/endo`](../app/api/patients/[id]/endo/route.ts) | GET A R D / POST A D | Legacy |
| [`/api/patients/[id]/endo/[treatmentId]`](../app/api/patients/[id]/endo/[treatmentId]/route.ts) | PATCH A D | Legacy |
| [`/api/patients/[id]/endo/[treatmentId]/crown`](../app/api/patients/[id]/endo/[treatmentId]/crown/route.ts) | PATCH A D | Legacy |
| [`/api/patients/[id]/endo/[treatmentId]/visits`](../app/api/patients/[id]/endo/[treatmentId]/visits/route.ts) | PUT A D | Legacy |
| [`/api/patients/[id]/endo/[treatmentId]/visits/[endoVisitId]/addenda`](../app/api/patients/[id]/endo/[treatmentId]/visits/[endoVisitId]/addenda/route.ts) | POST A D | Legacy |
| [`/api/patients/[id]/family`](../app/api/patients/[id]/family/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/historical-documents`](../app/api/patients/[id]/historical-documents/route.ts) | GET A R D / POST A R | Legacy |
| [`/api/patients/[id]/historical-documents/[documentId]/correct`](../app/api/patients/[id]/historical-documents/[documentId]/correct/route.ts) | POST A | Legacy |
| [`/api/patients/[id]/historical-documents/preview`](../app/api/patients/[id]/historical-documents/preview/route.ts) | POST A R | Legacy |
| [`/api/patients/[id]/intake-history`](../app/api/patients/[id]/intake-history/route.ts) | GET A D / POST A D | Legacy |
| [`/api/patients/[id]/ledger`](../app/api/patients/[id]/ledger/route.ts) | GET A R D C F | restricted ledger, native data projection |
| [`/api/patients/[id]/legacy`](../app/api/patients/[id]/legacy/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/legacy-balance-arrangement`](../app/api/patients/[id]/legacy-balance-arrangement/route.ts) | GET A R D C F / POST A R / PATCH A R | Legacy |
| [`/api/patients/[id]/legacy-onboarding`](../app/api/patients/[id]/legacy-onboarding/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/legacy-treatments`](../app/api/patients/[id]/legacy-treatments/route.ts) | GET A R D / POST A R | Legacy |
| [`/api/patients/[id]/legacy-treatments/[agreementId]/void`](../app/api/patients/[id]/legacy-treatments/[agreementId]/void/route.ts) | GET A / POST A | Legacy |
| [`/api/patients/[id]/legacy-treatments/preview`](../app/api/patients/[id]/legacy-treatments/preview/route.ts) | POST A R | Legacy |
| [`/api/patients/[id]/materials`](../app/api/patients/[id]/materials/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/medical-history`](../app/api/patients/[id]/medical-history/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/patients/[id]/merge`](../app/api/patients/[id]/merge/route.ts) | POST A | Legacy |
| [`/api/patients/[id]/photo`](../app/api/patients/[id]/photo/route.ts) | PUT A R D | Legacy |
| [`/api/patients/[id]/plans`](../app/api/patients/[id]/plans/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/prescriptions`](../app/api/patients/[id]/prescriptions/route.ts) | GET A D | GET records |
| [`/api/patients/[id]/problems`](../app/api/patients/[id]/problems/route.ts) | GET A R D / POST A D | Legacy |
| [`/api/patients/[id]/referrals`](../app/api/patients/[id]/referrals/route.ts) | GET A R D / POST A D | Legacy |
| [`/api/patients/[id]/timeline`](../app/api/patients/[id]/timeline/route.ts) | GET A R D | Legacy |
| [`/api/patients/[id]/treatment-financial-context`](../app/api/patients/[id]/treatment-financial-context/route.ts) | GET A R C F | Legacy |
| [`/api/patients/[id]/vitals`](../app/api/patients/[id]/vitals/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/patients/[id]/workflow`](../app/api/patients/[id]/workflow/route.ts) | GET A R D S | Legacy |
| [`/api/patients/import`](../app/api/patients/import/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/patients/import/legacy`](../app/api/patients/import/legacy/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/payables`](../app/api/payables/route.ts) | GET A R F / POST A R | Legacy |
| [`/api/payments`](../app/api/payments/route.ts) | GET A C F / POST A R C | POST collect |
| [`/api/payments/[id]/correct`](../app/api/payments/[id]/correct/route.ts) | POST A | Legacy |
| [`/api/payments/attempts/retire`](../app/api/payments/attempts/retire/route.ts) | POST A R C | Legacy |
| [`/api/ping`](../app/api/ping/route.ts) | GET public | Separate session, restricted public projection or service credential per method |
| [`/api/plan-items/[id]/case`](../app/api/plan-items/[id]/case/route.ts) | PUT A R D | Legacy |
| [`/api/plan-items/[id]/dependencies`](../app/api/plan-items/[id]/dependencies/route.ts) | POST A R D / DELETE A R D | Legacy |
| [`/api/plan-templates`](../app/api/plan-templates/route.ts) | GET A R D | Legacy |
| [`/api/planned-visits/[id]/rebook`](../app/api/planned-visits/[id]/rebook/route.ts) | POST A R D | Legacy |
| [`/api/planned-visits/[id]/schedule`](../app/api/planned-visits/[id]/schedule/route.ts) | POST A R D | Legacy |
| [`/api/plans`](../app/api/plans/route.ts) | GET A R C F / POST A R D | Legacy |
| [`/api/plans/[id]`](../app/api/plans/[id]/route.ts) | POST A R / PATCH A R | Legacy |
| [`/api/plans/[id]/agreement-amendment`](../app/api/plans/[id]/agreement-amendment/route.ts) | GET A / POST A / PUT A | Legacy |
| [`/api/plans/[id]/consent`](../app/api/plans/[id]/consent/route.ts) | POST A R | Legacy |
| [`/api/plans/[id]/financial-approval`](../app/api/plans/[id]/financial-approval/route.ts) | POST A R | Legacy |
| [`/api/plans/[id]/items`](../app/api/plans/[id]/items/route.ts) | POST A R D / PATCH A R D / DELETE A R D | Legacy |
| [`/api/plans/[id]/reconcile`](../app/api/plans/[id]/reconcile/route.ts) | GET A / POST A / PUT A | Legacy |
| [`/api/plans/proposals`](../app/api/plans/proposals/route.ts) | GET A R / POST A R | Legacy |
| [`/api/plans/reminders`](../app/api/plans/reminders/route.ts) | POST A R D | Legacy |
| [`/api/portal/appointments`](../app/api/portal/appointments/route.ts) | GET portal | Separate session, restricted public projection or service credential per method |
| [`/api/portal/appointments/confirm`](../app/api/portal/appointments/confirm/route.ts) | POST portal | Separate session, restricted public projection or service credential per method |
| [`/api/portal/intake`](../app/api/portal/intake/route.ts) | GET portal / POST portal | Separate session, restricted public projection or service credential per method |
| [`/api/portal/login`](../app/api/portal/login/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/portal/logout`](../app/api/portal/logout/route.ts) | POST public | Separate session, restricted public projection or service credential per method |
| [`/api/portal/me`](../app/api/portal/me/route.ts) | GET portal | Separate session, restricted public projection or service credential per method |
| [`/api/portal/messages`](../app/api/portal/messages/route.ts) | GET portal / POST portal / PATCH portal / DELETE portal | Separate session, restricted public projection or service credential per method |
| [`/api/portal/statement`](../app/api/portal/statement/route.ts) | GET portal | Separate session, restricted public projection or service credential per method |
| [`/api/prescriptions`](../app/api/prescriptions/route.ts) | POST A D | POST prescription with active clinician identity |
| [`/api/prescriptions/[id]/void`](../app/api/prescriptions/[id]/void/route.ts) | POST A D | Legacy |
| [`/api/print-log`](../app/api/print-log/route.ts) | POST A R D C F | receipt print only |
| [`/api/problems/[id]`](../app/api/problems/[id]/route.ts) | PATCH A R D | Legacy |
| [`/api/provider-blocks`](../app/api/provider-blocks/route.ts) | GET A R D / POST A | Legacy |
| [`/api/provider-blocks/[id]`](../app/api/provider-blocks/[id]/route.ts) | DELETE A | Legacy |
| [`/api/recall`](../app/api/recall/route.ts) | GET A R D / POST A R | Legacy |
| [`/api/referrals/[id]`](../app/api/referrals/[id]/route.ts) | PATCH A R D | Legacy |
| [`/api/referrals/[id]/transition`](../app/api/referrals/[id]/transition/route.ts) | POST A R D | Legacy |
| [`/api/referrals/mine`](../app/api/referrals/mine/route.ts) | GET A D | Legacy |
| [`/api/report`](../app/api/report/route.ts) | GET A R D | Legacy |
| [`/api/reports`](../app/api/reports/route.ts) | GET A F | View permission and report ID checked server-side. Reception has an operational subset. Daily outflow and expense payees require administrator access |
| [`/api/reports/daily-clinic`](../app/api/reports/daily-clinic/route.ts) | GET A | Legacy |
| [`/api/reports/saved`](../app/api/reports/saved/route.ts) | GET A R D F / POST A R D / PATCH A R D / DELETE A R D | Legacy |
| [`/api/service-materials`](../app/api/service-materials/route.ts) | GET A R D / POST A R / DELETE A R | Legacy |
| [`/api/services`](../app/api/services/route.ts) | GET A R D F / POST A | Legacy |
| [`/api/services/[id]`](../app/api/services/[id]/route.ts) | PATCH A | Legacy |
| [`/api/services/prices`](../app/api/services/prices/route.ts) | POST A | Legacy |
| [`/api/services/provisional`](../app/api/services/provisional/route.ts) | POST A | Legacy |
| [`/api/settings`](../app/api/settings/route.ts) | GET A R D / POST A R D / PATCH A R D | Legacy |
| [`/api/settings/patient-numbering`](../app/api/settings/patient-numbering/route.ts) | Published route | Owner-bound settings; external watermark and maintenance conditions in the numbering service |
| [`/api/settings/owner-identity`](../app/api/settings/owner-identity/route.ts) | Published route | Verified owner proof and active clinician link |
| [`/api/settings/ai`](../app/api/settings/ai/route.ts) | GET A / PUT A | No panel grant; retain administrative / command guard |
| [`/api/settings/ai/providers`](../app/api/settings/ai/providers/route.ts) | GET A / POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/ai/providers/[id]`](../app/api/settings/ai/providers/[id]/route.ts) | PUT A / DELETE A | No panel grant; retain administrative / command guard |
| [`/api/settings/ai/providers/[id]/test`](../app/api/settings/ai/providers/[id]/test/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/ai/providers/reorder`](../app/api/settings/ai/providers/reorder/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/ai/test`](../app/api/settings/ai/test/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/appointment-services`](../app/api/settings/appointment-services/route.ts) | GET A R D / POST A | GET booking catalogue / POST create |
| [`/api/settings/appointment-services/[id]`](../app/api/settings/appointment-services/[id]/route.ts) | PATCH A | PATCH edit / activation, combined fields require both actions |
| [`/api/settings/backup`](../app/api/settings/backup/route.ts) | GET A | No panel grant; retain administrative / command guard |
| [`/api/settings/backup/archive/[backupId]`](../app/api/settings/backup/archive/[backupId]/route.ts) | DELETE A | No panel grant; retain administrative / command guard |
| [`/api/settings/backup/config`](../app/api/settings/backup/config/route.ts) | GET A R D / POST A | GET returns 405. Administrative command guard for POST |
| [`/api/settings/backup/restore`](../app/api/settings/backup/restore/route.ts) | GET A R D / POST A | GET returns 405. Administrative command guard for POST |
| [`/api/settings/backup/run`](../app/api/settings/backup/run/route.ts) | GET A R D / POST A | GET returns 405. Administrative command guard for POST |
| [`/api/settings/display/announcements`](../app/api/settings/display/announcements/route.ts) | GET A R D / POST A | Legacy |
| [`/api/settings/display/announcements/[id]`](../app/api/settings/display/announcements/[id]/route.ts) | PATCH A / DELETE A | Legacy |
| [`/api/settings/display/announcements/reorder`](../app/api/settings/display/announcements/reorder/route.ts) | PATCH A | Legacy |
| [`/api/settings/history`](../app/api/settings/history/route.ts) | GET A | Legacy |
| [`/api/settings/login-photo`](../app/api/settings/login-photo/route.ts) | GET A / POST A / PATCH A | Legacy |
| [`/api/settings/material-rates`](../app/api/settings/material-rates/route.ts) | GET A R D / POST A | Legacy |
| [`/api/settings/messaging`](../app/api/settings/messaging/route.ts) | GET A / PUT A | No panel grant; retain administrative / command guard |
| [`/api/settings/messaging/test`](../app/api/settings/messaging/test/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/production-backup`](../app/api/settings/production-backup/route.ts) | POST A | No panel grant; retain administrative / command guard |
| [`/api/settings/readiness`](../app/api/settings/readiness/route.ts) | GET A | Legacy |
| [`/api/settings/reset`](../app/api/settings/reset/route.ts) | GET A / POST A | No panel grant; retain administrative / command guard |
| [`/api/shifts`](../app/api/shifts/route.ts) | GET A R D C F / POST A R C / PATCH A R C | Legacy |
| [`/api/staff-access`](../app/api/staff-access/route.ts) | GET · new | GET verified owner / bounded manager directory |
| [`/api/staff-access/[id]`](../app/api/staff-access/[id]/route.ts) | GET / PATCH · new | GET target / PATCH reviewed overrides |
| [`/api/staff/referrals`](../app/api/staff/referrals/route.ts) | GET | Exact scoped referral booking/close subset |
| [`/api/staff-clinic/patient`](../app/api/staff-clinic/patient/route.ts) | GET / POST · new | GET exact file and selected projection / POST arrival |
| [`/api/tasks`](../app/api/tasks/route.ts) | GET A R D / POST A R D | Legacy |
| [`/api/tasks/[id]`](../app/api/tasks/[id]/route.ts) | GET A R D / PATCH A R D | Legacy |
| [`/api/tasks/[id]/checklist`](../app/api/tasks/[id]/checklist/route.ts) | POST A R D | Legacy |
| [`/api/tasks/[id]/comments`](../app/api/tasks/[id]/comments/route.ts) | POST A R D | Legacy |
| [`/api/tasks/[id]/links`](../app/api/tasks/[id]/links/route.ts) | POST A R D / DELETE A R D | Legacy |
| [`/api/users`](../app/api/users/route.ts) | GET A / POST A | No panel grant; retain administrative / command guard |
| [`/api/users/[id]`](../app/api/users/[id]/route.ts) | PATCH A | No panel grant; retain administrative / command guard |
| [`/api/visits`](../app/api/visits/route.ts) | GET A R D S / POST A R D | Legacy |
| [`/api/visits/[id]`](../app/api/visits/[id]/route.ts) | PATCH A R D / DELETE A | Legacy |
| [`/api/visits/[id]/billing-preview`](../app/api/visits/[id]/billing-preview/route.ts) | GET A R D | Legacy |
| [`/api/visits/[id]/clinical`](../app/api/visits/[id]/clinical/route.ts) | GET A R D S / POST A D S | Legacy |
| [`/api/visits/[id]/financial-context`](../app/api/visits/[id]/financial-context/route.ts) | GET A R D S | Legacy |
| [`/api/visits/[id]/materials`](../app/api/visits/[id]/materials/route.ts) | GET A R D | Legacy |
| [`/api/visits/[id]/next`](../app/api/visits/[id]/next/route.ts) | POST A R D | Legacy |
| [`/api/visits/[id]/reception-handoff`](../app/api/visits/[id]/reception-handoff/route.ts) | POST A R | Legacy |
| [`/api/visits/[id]/walkout`](../app/api/visits/[id]/walkout/route.ts) | GET A R D | Legacy |
| [`/api/visits/readiness`](../app/api/visits/readiness/route.ts) | GET A R D S | Legacy |
| [`/api/waiting-list`](../app/api/waiting-list/route.ts) | GET A R D / POST A R D | POST create within patient scope |
| [`/api/waiting-list/[id]`](../app/api/waiting-list/[id]/route.ts) | GET A R D / PATCH A R D | PATCH preferences and close only |
| [`/api/webhooks/sms`](../app/api/webhooks/sms/route.ts) | GET webhook / POST webhook | Separate session, restricted public projection or service credential per method |
| [`/api/webhooks/whatsapp`](../app/api/webhooks/whatsapp/route.ts) | GET webhook / POST webhook | Separate session, restricted public projection or service credential per method |
