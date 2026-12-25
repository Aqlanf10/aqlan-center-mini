/** Frozen runtime mirror of migration 0174. Never derive a historical SQL
 * checksum dynamically from the current permission catalogue. */
import { checksumOf, type MigrationFile } from "./migration-files";

export const STAFF_REVOCATION_GOVERNANCE_KEYS_SQL = `-- Expand the immutable staff revocation evidence key allowlist from 79 to 95.
-- Historical evidence/receipt rows and append-only triggers remain untouched.
-- Keep every 0170 key, cardinality and non-null-member guard; add only the reviewed governance grants.
ALTER TABLE staff_revocation_evidence
  DROP CONSTRAINT staff_revocation_evidence_revoked_check;

ALTER TABLE staff_revocation_evidence
  ADD CONSTRAINT staff_revocation_evidence_revoked_check CHECK (
    cardinality(revoked) BETWEEN 1 AND 120 AND array_position(revoked, NULL) IS NULL
    AND revoked <@ ARRAY[
      'canViewPatients','canAddPatient','canEditPatientName','canUploadXrays',
      'canViewAllPatients','canEditPatient','canDeletePatient','canExportData',
      'canViewAppointments','canCreateAppointments','canEditAppointments','canCancelAppointments','canOverrideCapacity','canExportAppointments',
      'canViewVisits','canCreateVisits','canEditVisits','canDeleteVisits','canExportVisits',
      'canViewClinicalRecord','canDocumentClinicalVisit','canViewPlans','canEditPlans',
      'canViewPrescriptions','canWritePrescriptions','canViewVisitFinancialContext','canManageRadiologyRequests',
      'canViewLabOrders','canCreateLabOrders','canEditLabOrders','canCancelLabOrders','canManageLabPricing','canManageLabDirectory','canManageLabServices',
      'canViewPatientPayments','canViewInvoices','canCreateInvoices','canCancelMistakenInvoices','canCorrectInvoices',
      'canCollectPayments','canRefundPayments','canPrintOwnReceipts','canPrintAllReceipts','canOperateShift',
      'canViewExpenses','canCreateExpenses','canViewClinicFinance','canViewCommissions','canManageSupplierFinance',
      'operateShift','collectPayments','createExpenses','viewPatientLedger',
      'viewReports','viewSuppliers','viewCommissions','viewReconciliation',
      'canViewOperationalReports','canViewFinancialReports','canExportReports','canManageSharedReportTemplates',
      'canViewInventory','canManageInventory','canRecordInventoryMovements','canViewInventoryValue','canApproveProcurement',
      'canViewHrDirectory','canManageHrAttendance','canManageHrStaff','canManageHrPayroll','canManageHrContracts','canApproveHrLeaves','canDisburseHrPayroll',
      'canViewSettings','canEditOperationalSettings','canEditFinanceSettings',
      'canManageUsers','canViewAudit','canUseAiChat',
      'canAssignOrthoDoctor','canLinkOrthoAgreement','canManageLabAccounting','canManageOrthoCases',
      'canManageOrthoCoverage','canManageProviderBlocks','canMarkRecall','canRecordOrthoAdjustment',
      'canRecordPlanConsent','canResolveLabExceptions','canSetLabOrderCost','canUseMessages',
      'canUseTasks','canViewAllAppointments','canViewCostPrices','canViewXrays'
    ]::text[]
  );
`;

export const STAFF_REVOCATION_GOVERNANCE_KEYS_MIGRATION: MigrationFile = {
  version: "0174",
  name: "staff_revocation_evidence_governance_keys",
  filename: "0174_staff_revocation_evidence_governance_keys.sql",
  sql: STAFF_REVOCATION_GOVERNANCE_KEYS_SQL,
  checksum: checksumOf(STAFF_REVOCATION_GOVERNANCE_KEYS_SQL),
};
