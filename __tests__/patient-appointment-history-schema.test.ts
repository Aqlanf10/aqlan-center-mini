import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checksumOf, loadMigrationFiles } from "../lib/migration-files";
import { PATIENT_APPOINTMENT_HISTORY_SQL } from "../lib/patient-appointment-history-schema";

describe("patient appointment history index provenance", () => {
  it("uses identical numbered/runtime bytes within the reviewed composed migration chain", async () => {
    const sql = readFileSync("migrations/0067_patient_appointment_history_index.sql", "utf8");
    expect(sql).toBe(PATIENT_APPOINTMENT_HISTORY_SQL);
    const files = await loadMigrationFiles();
    expect(files.find(file => file.version === "0067")).toEqual({
      version: "0067", name: "patient_appointment_history_index",
      filename: "0067_patient_appointment_history_index.sql", sql, checksum: checksumOf(sql),
    });
    expect(files.filter(file => file.version >= "0066").map(file => file.filename)).toEqual([
      "0066_agreement_delta_amendments.sql",
      "0067_patient_appointment_history_index.sql",
      "0068_collection_attempt_retirements.sql",
      "0069_unpaid_currency_transitions.sql",
      "0078_agreement_reconciliation.sql",
      "0087_agreement_reminder_metadata.sql",
      "0089_lab_shade_specification.sql",
      "0140_ortho_clinical_workspaces.sql",
      "0145_invoiced_service_category_guard.sql",
      "0146_document_photo_appearance.sql",
      "0147_doctor_revocation_evidence.sql",
      "0148_staff_revocation_evidence.sql",
      "0149_prescription_doctor_snapshot.sql",
      "0150_radiology_requests.sql",
      "0151_invoice_advance_allocations.sql",
      "0152_invoice_archive.sql",
      "0153_invoice_service_additions.sql",
      "0154_insurance_billing.sql",
      "0155_insurance_company_settings.sql",
      "0156_lab_work_intents.sql",
      "0157_lab_dispatch_and_units.sql",
      "0158_lab_operations_custody_and_agreements.sql",
      "0159_ortho_followup_coverage.sql",
      "0160_ortho_adjustment_photos.sql",
      "0161_hr_staff_lifecycle_and_suspension.sql",
      "0162_inventory_procurement.sql",
      "0163_inventory_custody.sql",
      "0164_inventory_supplier_finance.sql",
      "0165_supplier_partial_returns.sql",
      "0166_supplier_advances_and_opening_import.sql",
      "0167_ortho_privacy_permissions.sql",
      "0168_ortho_advanced_workspace.sql",
      "0169_owner_clinician_binding.sql",
      "0170_staff_revocation_evidence_keys.sql",
      "0171_ortho_ceph_single_clinician.sql",
      "0172_patient_portal_security.sql",
      "0173_patient_portal_policies_and_announcements.sql",
      "0174_staff_revocation_evidence_governance_keys.sql",
      "0175_staff_session_logout_revocations.sql",
      "0176_owner_user_trash_guard.sql",
      "0177_owner_full_backup_download_grant.sql",
      "0178_legacy_inventory_expiry_issue_evidence.sql",
    ]);
  });

  it("adds only the measured index, without adopting a same-name object or changing rows", () => {
    const body = PATIENT_APPOINTMENT_HISTORY_SQL.replace(/^--.*$/gm, "").trim();
    expect(body).toBe("CREATE INDEX appointments_patient_history_idx\n  ON appointments (patient_id, scheduled_date, scheduled_time, id);");
    const db = readFileSync("lib/db.ts", "utf8");
    expect(db).toMatch(/applyRuntimeMigrationFiles\(getPool\(\),\s*\[\{\s*version:\s*"0067"/);
    expect(db).toContain("checksum: checksumOf(PATIENT_APPOINTMENT_HISTORY_SQL)");
  });
});
