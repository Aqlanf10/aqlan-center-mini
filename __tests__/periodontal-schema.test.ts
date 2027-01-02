import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PERIODONTAL_SQL } from "../lib/periodontal-schema";

describe("unregistered periodontal SQL source contract (SQL never executed)", () => {
  it("adds only two measurement tables, without touching existing rows or changing ownership", () => {
    expect(PERIODONTAL_SQL.match(/CREATE TABLE IF NOT EXISTS (\w+)/g)?.map((line) => line.split(" ").pop()))
      .toEqual(["periodontal_records", "periodontal_sites"]);
    expect(PERIODONTAL_SQL).not.toMatch(/\b(DROP|ALTER TABLE|TRUNCATE)\b|^\s*(UPDATE|DELETE|INSERT)\s/im);
    expect(PERIODONTAL_SQL).not.toMatch(/currency|amount_minor|plan_id|case_id|doctor_id|visit_id|diagnosis|severity/i);
  });
  it("does not register schema, a numbered migration, a route or an editor", () => {
    expect(readFileSync("lib/db.ts", "utf8")).not.toContain("PERIODONTAL_SQL");
    const files = readdirSync("migrations").filter((name) => /^\d{4}_.*\.sql$/.test(name));
    expect(files).toHaveLength(101);
    expect(files).toContain("0066_agreement_delta_amendments.sql");
    expect(files).toContain("0067_patient_appointment_history_index.sql");
    expect(files).toContain("0068_collection_attempt_retirements.sql");
    expect(files).toContain("0069_unpaid_currency_transitions.sql");
    expect(files).toContain("0089_lab_shade_specification.sql");
    expect(files).toContain("0140_ortho_clinical_workspaces.sql");
    expect(files).toContain("0145_invoiced_service_category_guard.sql");
    expect(files).toContain("0147_doctor_revocation_evidence.sql");
    expect(files).toContain("0148_staff_revocation_evidence.sql");
    expect(files).toContain("0149_prescription_doctor_snapshot.sql");
    expect(files).toContain("0150_radiology_requests.sql");
    expect(files).toContain("0151_invoice_advance_allocations.sql");
    expect(files).toContain("0152_invoice_archive.sql");
    expect(files).toContain("0153_invoice_service_additions.sql");
    expect(files).toContain("0154_insurance_billing.sql");
    expect(files).toContain("0155_insurance_company_settings.sql");
    expect(files).toContain("0156_lab_work_intents.sql");
    expect(files).toContain("0157_lab_dispatch_and_units.sql");
    expect(files).toContain("0158_lab_operations_custody_and_agreements.sql");
    expect(files).toContain("0159_ortho_followup_coverage.sql");
    expect(files).toContain("0160_ortho_adjustment_photos.sql");
    expect(files).toContain("0161_hr_staff_lifecycle_and_suspension.sql");
    expect(files).toContain("0162_inventory_procurement.sql");
    expect(files).toContain("0163_inventory_custody.sql");
    expect(files).toContain("0164_inventory_supplier_finance.sql");
    expect(files).toContain("0165_supplier_partial_returns.sql");
    expect(files).toContain("0166_supplier_advances_and_opening_import.sql");
    expect(files).toContain("0167_ortho_privacy_permissions.sql");
    expect(files).toContain("0168_ortho_advanced_workspace.sql");
    expect(files).toContain("0169_owner_clinician_binding.sql");
    expect(files).toContain("0170_staff_revocation_evidence_keys.sql");
    expect(files).toContain("0171_ortho_ceph_single_clinician.sql");
    expect(files).toContain("0172_patient_portal_security.sql");
    expect(files).toContain("0173_patient_portal_policies_and_announcements.sql");
    expect(files).toContain("0174_staff_revocation_evidence_governance_keys.sql");
    expect(files).toContain("0175_staff_session_logout_revocations.sql");
    expect(files).toContain("0176_owner_user_trash_guard.sql");
    expect(files).toContain("0177_owner_full_backup_download_grant.sql");
    expect(files).toContain("0178_legacy_inventory_expiry_issue_evidence.sql");
    expect(files).toContain("0146_document_photo_appearance.sql");
    expect(files.filter(name => /^005[12]_/.test(name)).sort()).toEqual(["0051_ortho_treatment_strategy.sql", "0052_ortho_assessment.sql"]);
    expect(readdirSync("migrations")).toContain("0061_invoice_correction_lineage.sql");
    expect(readdirSync("migrations").some((name) => name.includes("periodontal"))).toBe(false);
    expect(readdirSync("app/api/patients/[id]")).not.toContain("periodontal");
    expect(readFileSync("components/DentalChart.tsx", "utf8")).toContain("recordingAvailable={false}");
  });
  it("makes observed values nullable and never defaults them to normal or negative", () => {
    expect(PERIODONTAL_SQL).toMatch(/depth_mm\s+NUMERIC CHECK/);
    expect(PERIODONTAL_SQL).toMatch(/bleeding\s+BOOLEAN,/);
    expect(PERIODONTAL_SQL).not.toMatch(/depth_mm[^\n]*DEFAULT|bleeding[^\n]*DEFAULT/);
    expect(PERIODONTAL_SQL).toContain("depth_mm < 'Infinity'::numeric");
  });
  it("guards identities, predecessor, replay and unique positional sites", () => {
    expect(PERIODONTAL_SQL).toContain("CONSTRAINT periodontal_records_one_request UNIQUE (recorded_by, request_key)");
    expect(PERIODONTAL_SQL).toContain("PRIMARY KEY (record_id, surface, position)");
    expect(PERIODONTAL_SQL).toContain("prior_record_id < id");
    expect(PERIODONTAL_SQL).toContain("CONSTRAINT periodontal_record_identity UNIQUE (id, patient_id, tooth_code)");
    expect(PERIODONTAL_SQL).toContain("FOREIGN KEY (prior_record_id, patient_id, tooth_code)");
    expect(PERIODONTAL_SQL).toContain("REFERENCES periodontal_records (id, patient_id, tooth_code)");
    expect(PERIODONTAL_SQL).toContain("ON UPDATE NO ACTION ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED");
    expect(PERIODONTAL_SQL).toContain("DEFERRABLE INITIALLY DEFERRED");
    expect(PERIODONTAL_SQL).not.toContain("ON DELETE CASCADE");
  });
  it("preserves the canonical patient-only merge update without permitting measurement rewrites", () => {
    expect(PERIODONTAL_SQL).toContain("NEW.patient_id <> OLD.patient_id");
    expect(PERIODONTAL_SQL).toContain("(to_jsonb(NEW) - 'patient_id') = (to_jsonb(OLD) - 'patient_id')");
    expect(PERIODONTAL_SQL).toContain("BEFORE UPDATE OR DELETE ON periodontal_records");
    expect(PERIODONTAL_SQL).toContain("BEFORE UPDATE OR DELETE ON periodontal_sites");
    expect(PERIODONTAL_SQL).not.toMatch(/UNIQUE \(patient_id, tooth_code/);
  });
  it("requires a complete six-position snapshot at commit without fabricating measurements", () => {
    expect(PERIODONTAL_SQL).toContain("COUNT(*) FROM periodontal_sites WHERE record_id = NEW.id) <> 6");
    expect(PERIODONTAL_SQL).toContain("depth_mm IS NOT NULL OR bleeding IS NOT NULL");
    expect(PERIODONTAL_SQL).toContain("CREATE CONSTRAINT TRIGGER periodontal_record_complete");
  });
  it("bounds raw replay identifiers and rejects any non-grammar character without end anchors", () => {
    expect(PERIODONTAL_SQL).toContain("length(request_key) BETWEEN 8 AND 128 AND request_key !~ '[^A-Za-z0-9._:-]'");
    expect(PERIODONTAL_SQL).toContain("length(request_fingerprint) = 64 AND request_fingerprint !~ '[^a-f0-9]'");
  });
});
