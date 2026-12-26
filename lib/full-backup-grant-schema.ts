import { checksumOf, type MigrationFile } from "./migration-files";

export const FULL_BACKUP_GRANT_SQL = `-- 0177: explicit per-account full backup export delegation; default denied.
ALTER TABLE public.users ADD COLUMN full_backup_download_grant JSONB;
CREATE FUNCTION public.aqlan_clear_stale_full_backup_grant() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.is_active IS DISTINCT FROM NEW.is_active OR OLD.role IS DISTINCT FROM NEW.role
     OR OLD.password_hash IS DISTINCT FROM NEW.password_hash THEN
    NEW.full_backup_download_grant := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER clear_stale_full_backup_grant
BEFORE UPDATE OF is_active, role, password_hash ON public.users
FOR EACH ROW EXECUTE FUNCTION public.aqlan_clear_stale_full_backup_grant();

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
      'canUseTasks','canViewAllAppointments','canViewCostPrices','canViewXrays','canDownloadFullBackup'
    ]::text[]
  );
`;
export const FULL_BACKUP_GRANT_MIGRATION: MigrationFile = { version: "0177", name: "owner_full_backup_download_grant", filename: "0177_owner_full_backup_download_grant.sql", sql: FULL_BACKUP_GRANT_SQL, checksum: checksumOf(FULL_BACKUP_GRANT_SQL) };
