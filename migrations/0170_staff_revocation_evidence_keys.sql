-- Expand staff_revocation_evidence.revoked CHECK constraint to cover all 79
-- delegable staff permission keys across all 6 roles (preserving 0148 immutability).
ALTER TABLE staff_revocation_evidence
  DROP CONSTRAINT IF EXISTS staff_revocation_evidence_revoked_check;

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
      'canManageUsers','canViewAudit','canUseAiChat'
    ]::text[]
  );
