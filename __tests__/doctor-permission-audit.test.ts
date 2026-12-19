import { expect, it } from "vitest";
import { isIsolatedDoctorPermissionChange, doctorPermissionAuditChanges } from "../lib/doctor-permission-audit";
import { doctorPermissionDraftDelta } from "../lib/doctor-permissions-draft";
import { parseDoctorPermissions } from "../lib/doctor-permissions";

it("selects only actual nonfinancial-only changes after existing draft normalization", () => {
  const raw = '{"canAddPatient":false}';
  const draft = { ...parseDoctorPermissions(raw, "doctor"), canAddPatient: true };
  expect(isIsolatedDoctorPermissionChange({}, doctorPermissionDraftDelta(raw, draft)!)).toBe(true);
  expect(isIsolatedDoctorPermissionChange({}, doctorPermissionDraftDelta(raw, parseDoctorPermissions(raw, "doctor"))!)).toBe(false);
  expect(isIsolatedDoctorPermissionChange({}, undefined)).toBe(false);
});
it.each([
  [{ displayName: "Synthetic" }, { canAddPatient: true }],
  [{ role: "doctor" }, { canAddPatient: true }],
  [{ isActive: true }, { canAddPatient: true }],
  [{ commissionConfig: {} }, { canAddPatient: true }],
  [{ clearCommissionConfig: true }, { canAddPatient: true }],
  [{}, { canAddPatient: true, canViewClinicRevenue: true }],
  [{}, { canViewClinicRevenue: true }],
])("leaves mixed and legacy operations on the legacy audit path (%j)", (patch, delta) => {
  expect(isIsolatedDoctorPermissionChange(patch, delta)).toBe(false);
});
it("records only allowlisted actual boolean changes, respecting existing defaults", () => {
  const current = parseDoctorPermissions(null, "doctor");
  expect(doctorPermissionAuditChanges(null, { canAddPatient: current.canAddPatient })).toEqual({});
  expect(doctorPermissionAuditChanges('{"canAddPatient":false}', { canAddPatient: true, canViewClinicRevenue: true }))
    .toEqual({ canAddPatient: true });
  expect(isIsolatedDoctorPermissionChange({}, { canAddPatient: true, canViewAllAppointments: false, canOverrideCapacity: true })).toBe(true);
});
