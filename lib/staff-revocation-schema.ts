export const STAFF_REVOCATION_SQL = `-- No account FK: evidence survives independent account lifecycle operations.
CREATE TABLE staff_revocation_evidence (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_id integer NOT NULL CHECK (target_id > 0),
  target_role text NOT NULL CHECK (target_role IN ('reception','cashier','accountant','doctor','assistant','admin')),
  actor_id integer NOT NULL CHECK (actor_id > 0 AND actor_id <> target_id),
  actor_role text NOT NULL CHECK (actor_role <> ''),
  revoked text[] NOT NULL CHECK (
    cardinality(revoked) BETWEEN 1 AND 80 AND array_position(revoked, NULL) IS NULL
    AND revoked <@ ARRAY[
      'canViewPatients','canAddPatient','canEditPatientName','canUploadXrays',
      'canViewAllPatients','canEditPatient','canDeletePatient','canExportData',
      'canViewAppointments','canCreateAppointments','canEditAppointments','canCancelAppointments','canOverrideCapacity',
      'canViewVisits','canCreateVisits','canEditVisits','canDeleteVisits',
      'canViewClinicalRecord','canDocumentClinicalVisit','canViewPlans','canEditPlans',
      'canViewPrescriptions','canWritePrescriptions','canViewVisitFinancialContext',
      'canViewLabOrders','canCreateLabOrders','canEditLabOrders','canCancelLabOrders','canManageLabPricing',
      'canViewPatientPayments','canViewInvoices','canCreateInvoices','canCancelMistakenInvoices',
      'canCollectPayments','canRefundPayments','canPrintOwnReceipts','canPrintAllReceipts','canOperateShift',
      'canViewExpenses','canCreateExpenses','canViewClinicFinance','canViewCommissions',
      'operateShift','collectPayments','createExpenses','viewPatientLedger',
      'viewReports','viewSuppliers','viewCommissions','viewReconciliation',
      'canViewOperationalReports','canViewFinancialReports','canExportReports',
      'canViewInventory','canManageInventory','canRecordInventoryMovements','canViewInventoryValue',
      'canViewHrDirectory','canManageHrAttendance','canManageHrStaff','canManageHrPayroll',
      'canViewSettings','canEditOperationalSettings','canEditFinanceSettings',
      'canManageUsers','canViewAudit','canUseAiChat'
    ]::text[]
  ),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 240),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX staff_revocation_order ON staff_revocation_evidence(target_id, id);
CREATE TABLE staff_revocation_receipts (
  evidence_id bigint PRIMARY KEY REFERENCES staff_revocation_evidence(id),
  audit_id bigint NOT NULL UNIQUE,
  delivered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION staff_revocation_append_only() RETURNS trigger LANGUAGE plpgsql AS $guard$
BEGIN
  RAISE EXCEPTION 'Staff revocation records are append only';
END;
$guard$;
CREATE TRIGGER staff_revocation_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON staff_revocation_evidence FOR EACH STATEMENT EXECUTE FUNCTION staff_revocation_append_only();
CREATE TRIGGER staff_revocation_receipts_immutable BEFORE UPDATE OR DELETE OR TRUNCATE
  ON staff_revocation_receipts FOR EACH STATEMENT EXECUTE FUNCTION staff_revocation_append_only();
`;
