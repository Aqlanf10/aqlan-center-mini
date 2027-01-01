import { loadMigrationFiles } from "../lib/migration-files";
import { describe, expect, it } from "vitest";
import { periodontalCandidateMigrationVersion } from "./postgres/_periodontal-fixture";

const baseline = () => Array.from({ length: 40 }, (_, index) => ({
  version: String(index + 1).padStart(4, "0"), filename: `${String(index + 1).padStart(4, "0")}_baseline.sql`,
}));
const invoice = { version: "0041", filename: "0041_invoice_clinical_linkage.sql" };
const legacy = { version: "0042", filename: "0042_legacy_treatment_agreements.sql" };

const coverage = { version: "0043", filename: "0043_legacy_treatment_coverage.sql" };

describe("inactive periodontal candidate uses a reviewed collision-free test-only version", () => {
  it("accepts the exact composed 0066–0069 chain and reviewed branch variants, retaining sentinel 9000", async () => {
    const files = await loadMigrationFiles();
    expect(files).toHaveLength(101);
    expect(files[92]).toMatchObject({ version: "0170", filename: "0170_staff_revocation_evidence_keys.sql" });
    expect(files[93]).toMatchObject({ version: "0171", filename: "0171_ortho_ceph_single_clinician.sql" });
    expect(files[94]).toMatchObject({ version: "0172", filename: "0172_patient_portal_security.sql" });
    expect(files[95]).toMatchObject({ version: "0173", filename: "0173_patient_portal_policies_and_announcements.sql" });
    expect(files[97]).toMatchObject({ version: "0175", filename: "0175_staff_session_logout_revocations.sql" });
    expect(files[99]).toMatchObject({ version: "0177", filename: "0177_owner_full_backup_download_grant.sql" });
    expect(files[100]).toMatchObject({ version: "0178", filename: "0178_legacy_inventory_expiry_issue_evidence.sql" });
    expect(files[98]).toMatchObject({ version: "0176", filename: "0176_owner_user_trash_guard.sql" });
    expect(files[96]).toMatchObject({ version: "0174", filename: "0174_staff_revocation_evidence_governance_keys.sql" });
    expect(files[91]).toMatchObject({ version: "0169", filename: "0169_owner_clinician_binding.sql" });
    expect(files[90]).toMatchObject({ version: "0168", filename: "0168_ortho_advanced_workspace.sql" });
    expect(files[89]).toMatchObject({ version: "0167", filename: "0167_ortho_privacy_permissions.sql" });
    expect(files[88]).toMatchObject({ version: "0166", filename: "0166_supplier_advances_and_opening_import.sql" });
    expect(files[87]).toMatchObject({ version: "0165", filename: "0165_supplier_partial_returns.sql" });
    expect(files[86]).toMatchObject({ version: "0164", filename: "0164_inventory_supplier_finance.sql" });
    expect(files[85]).toMatchObject({ version: "0163", filename: "0163_inventory_custody.sql" });
    expect(files[84]).toMatchObject({ version: "0162", filename: "0162_inventory_procurement.sql" });
    expect(files[83]).toMatchObject({ version: "0161", filename: "0161_hr_staff_lifecycle_and_suspension.sql" });
    expect(files[82]).toMatchObject({ version: "0160", filename: "0160_ortho_adjustment_photos.sql" });
    expect(files[81]).toMatchObject({ version: "0159", filename: "0159_ortho_followup_coverage.sql" });
    expect(files[80]).toMatchObject({ version: "0158", filename: "0158_lab_operations_custody_and_agreements.sql" });
    expect(files[79]).toMatchObject({ version: "0157", filename: "0157_lab_dispatch_and_units.sql" });
    expect(files[78]).toMatchObject({ version: "0156", filename: "0156_lab_work_intents.sql" });
    expect(files[77]).toMatchObject({ version: "0155", filename: "0155_insurance_company_settings.sql" });
    expect(files[76]).toMatchObject({ version: "0154", filename: "0154_insurance_billing.sql" });
    expect(files[75]).toMatchObject({ version: "0153", filename: "0153_invoice_service_additions.sql" });
    expect(files[74]).toMatchObject({ version: "0152", filename: "0152_invoice_archive.sql" });
    expect(files[73]).toMatchObject({ version: "0151", filename: "0151_invoice_advance_allocations.sql" });
    expect(files[70]).toMatchObject({ version: "0148", filename: "0148_staff_revocation_evidence.sql" });
    expect(files[71]).toMatchObject({ version: "0149", filename: "0149_prescription_doctor_snapshot.sql" });
    expect(files[72]).toMatchObject({ version: "0150", filename: "0150_radiology_requests.sql" });
    expect(files[69]).toMatchObject({ version: "0147", filename: "0147_doctor_revocation_evidence.sql" });
    expect(files[68]).toMatchObject({ version: "0146", filename: "0146_document_photo_appearance.sql" });
    expect(files[67]).toMatchObject({ version: "0145", filename: "0145_invoiced_service_category_guard.sql" });
    expect(files[66]).toMatchObject({ version: "0140", filename: "0140_ortho_clinical_workspaces.sql" });
    expect(files[65]).toMatchObject({ version: "0089", filename: "0089_lab_shade_specification.sql" });
    expect(files[64]).toMatchObject({ version: "0087", filename: "0087_agreement_reminder_metadata.sql" });
    expect(files[63]).toMatchObject({ version: "0078", filename: "0078_agreement_reconciliation.sql" });
    expect(files[62]).toMatchObject({ version: "0069", filename: "0069_unpaid_currency_transitions.sql" });
    expect(files[61]).toMatchObject({ version: "0068", filename: "0068_collection_attempt_retirements.sql" });
    expect(files[60]).toMatchObject({ version: "0067", filename: "0067_patient_appointment_history_index.sql" });
    expect(files[59]).toMatchObject({ version: "0066", filename: "0066_agreement_delta_amendments.sql" });
    expect(files[58]).toMatchObject({ version: "0065", filename: "0065_inventory_purchase_receipts.sql" });
    expect(files[57]).toMatchObject({version:"0064",filename:"0064_approved_agreement_principal.sql"});
    expect(periodontalCandidateMigrationVersion(files)).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,62))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,61))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,60))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.filter(file => file.version !== "0067"))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.filter(file => !["0066", "0068", "0069", "0078", "0087", "0089", "0140", "0145", "0146", "0147", "0148", "0149", "0150", "0151", "0152", "0153", "0154", "0155", "0156", "0157", "0158", "0159", "0160", "0161", "0162", "0163", "0164", "0165", "0166", "0167", "0168", "0169", "0170", "0171", "0172", "0173", "0174", "0175", "0176", "0177", "0178"].includes(file.version)))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,59))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,58))).toBe("9000");
    expect(periodontalCandidateMigrationVersion(files.slice(0,57))).toBe("9000");
    expect(()=>periodontalCandidateMigrationVersion([...files,{version:"0067",filename:"0067_unknown.sql"}])).toThrow();
    for (let index = 40; index < files.length; index++) {
      expect(()=>periodontalCandidateMigrationVersion(files.map((file,n)=>n===index?{...file,filename:`${file.version}_unknown.sql`}:file))).toThrow();
      if(index < files.length-1 && files[index].version !== "0067") expect(()=>periodontalCandidateMigrationVersion(files.filter((_,n)=>n!==index))).toThrow();
    }
  });
  it("keeps the pre-invoice baseline at test-only 0041", () => {
    expect(periodontalCandidateMigrationVersion(baseline())).toBe("0041");
  });
  it("preserves invoice 0041 and proposes test-only 0042", () => {
    expect(periodontalCandidateMigrationVersion([...baseline(), invoice])).toBe("0042");
  });
  it("preserves legacy 0042 when present and proposes test-only 0043", () => {
    expect(periodontalCandidateMigrationVersion([...baseline(), invoice, legacy])).toBe("0043");
  });
  it("preserves immutable coverage0043 and selects only test-only0044", () => {
    expect(periodontalCandidateMigrationVersion([...baseline(), invoice, legacy, coverage])).toBe("0044");
  });
  it("does not weaken gap, ordering, suffix or future-baseline guards", () => {
    expect(() => periodontalCandidateMigrationVersion(baseline().slice(1))).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), invoice, coverage])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), invoice, legacy, legacy])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), invoice, legacy, { ...coverage, filename: "0043_unreviewed.sql" }])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), invoice, legacy, coverage, { version: "0044", filename: "0044_future.sql" }])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline().slice(0, 39), invoice])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), legacy])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), { ...invoice, filename: "0041_unreviewed.sql" }])).toThrow();
    expect(() => periodontalCandidateMigrationVersion([...baseline(), invoice, legacy, { version: "0043", filename: "0043_future.sql" }])).toThrow();
  });
  it("recognizes only the root-allocated0059 extension without filling reserved gaps",()=>{
    const files=[...baseline(),invoice,legacy,coverage,{version:"0059",filename:"0059_invoice_debt_installments.sql"}];
    expect(periodontalCandidateMigrationVersion(files)).toBe("0060");
    expect(periodontalCandidateMigrationVersion([...files,{version:"0060",filename:"0060_historical_treatment_documents.sql"}])).toBe("0061");
    const corrections=[...files,{version:"0060",filename:"0060_historical_treatment_documents.sql"},{version:"0061",filename:"0061_invoice_correction_lineage.sql"}];
    expect(periodontalCandidateMigrationVersion(corrections)).toBe("0062");
    expect(()=>periodontalCandidateMigrationVersion([...corrections.slice(0,-1),{version:"0061",filename:"0061_unreviewed.sql"}])).toThrow();
    expect(()=>periodontalCandidateMigrationVersion([...files,{version:"0060",filename:"0060_unreviewed.sql"}])).toThrow();
    expect(()=>periodontalCandidateMigrationVersion([...files.slice(0,43),{version:"0059",filename:"0059_unreviewed.sql"}])).toThrow();
  });
  it("accepts only the exact composed HR/invoice chain and keeps the candidate test-only", () => {
    const hr = ["0045_hr_staff.sql", "0046_hr_tasks.sql", "0048_hr_contracts_attendance_leaves.sql", "0049_hr_payroll_disbursements.sql", "0050_hr_payroll_integrity.sql", "0056_hr_employment_history.sql", "0057_hr_schedule_policy_versions.sql", "0058_hr_temporal_write_receipts.sql"].map(filename => ({ version: filename.slice(0, 4), filename }));
    const files = [...baseline(), invoice, legacy, coverage, ...hr, {version:"0059",filename:"0059_invoice_debt_installments.sql"}, {version:"0060",filename:"0060_historical_treatment_documents.sql"}, {version:"0061",filename:"0061_invoice_correction_lineage.sql"}];
    expect(periodontalCandidateMigrationVersion(files)).toBe("0062");
    for (let index = 43; index < files.length; index++) {
      const changed = files.map((file, n) => n === index ? { ...file, filename: `${file.version}_unreviewed.sql` } : file);
      expect(() => periodontalCandidateMigrationVersion(changed)).toThrow();
      expect(() => periodontalCandidateMigrationVersion(files.filter((_, n) => n !== index))).toThrow();
    }
    const reordered = [...files]; [reordered[43], reordered[44]] = [reordered[44], reordered[43]];
    expect(() => periodontalCandidateMigrationVersion(reordered)).toThrow();
  });
});
