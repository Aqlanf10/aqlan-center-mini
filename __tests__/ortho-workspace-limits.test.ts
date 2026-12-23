import { expect, it } from "vitest";
import { clinicalWorkspaceAccess } from "../lib/ortho-privacy";
import { workspaceLimitKeys, workspaceLimitLabels, isolatedWorkspaceLimits } from "../lib/ortho-workspace-limits";
import { parseDoctorPermissions, DEFAULT_DOCTOR_PERMISSIONS } from "../lib/doctor-permissions";
import { doctorPermissionDraftDelta } from "../lib/doctor-permissions-draft";
import { provenDoctorRevocations } from "../lib/doctor-revocation";
import { doctorPermissionAuditChanges } from "../lib/doctor-permission-audit";
import { auditDisplayDetails } from "../lib/audit-display";
import { AUDIT_LABEL } from "../lib/audit";
import { canReadScanner } from "../lib/mini-ortho-scanner";

const resolve = (flags: object) => clinicalWorkspaceAccess("doctor", parseDoctorPermissions(flags));
const all = Object.fromEntries(workspaceLimitKeys.map(key => [key, true]));
const empty = Object.fromEntries(workspaceLimitKeys.map(key => [key, false]));

it("keeps absent flags absent, and never supplies missing image, patient, plan or role rights", () => {
  expect(parseDoctorPermissions(null)).toEqual(DEFAULT_DOCTOR_PERMISSIONS);
  expect(doctorPermissionDraftDelta(null, empty)).toEqual({});
  expect(clinicalWorkspaceAccess("admin", parseDoctorPermissions(all,"admin")))
    .toEqual(clinicalWorkspaceAccess("admin", parseDoctorPermissions(null,"admin")));
  for (const role of ["assistant","reception","cashier","accountant"]) {
    expect(parseDoctorPermissions(all,role)).toEqual(parseDoctorPermissions(null,role));
  }
  for (const mask of Array.from({length:32},(_,i)=>i)) {
    const base = Object.fromEntries(["canEditPatient","canViewXrays","canUploadXrays","canViewPlans","canEditPlans"]
      .map((key,i) => [key, Boolean(mask & 1 << i)]));
    const original = resolve(base);
    expect(resolve({...base,...empty})).toEqual(original);
    for (let i = 0; i < 2 ** workspaceLimitKeys.length; i++) {
      const limits = Object.fromEntries(workspaceLimitKeys.map((key,j) => [key, Boolean(i & 1 << j)]));
      const actual = resolve({...base,...limits});
      for (const area of ["permissions","sections","fields"] as const) {
        const prior: Record<string, boolean> = original[area];
        if (Object.entries(actual[area]).some(([key, value]) => value && !prior[key])) throw Error("expanded "+area);
      }
    }
  }
});

it("gates reading, saving, approvals, image measurement and cast independently while preserving the native session tab",()=>{
  const blocked = resolve({blockOrthoWorkspaceRead:true});
  expect(blocked.sections.sessions).toBe(true);
  expect(Object.keys(blocked.permissions).filter(k=>blocked.permissions[k as keyof typeof blocked.permissions])).toEqual(["module.visible"]);
  const read = resolve({blockOrthoWorkspaceEdit:true});
  expect(read.permissions).toMatchObject({"records.read":true,"records.edit":false,"reports.print":true,"reports.export":true,
    "photos.view":true,"plan.approve":false,"diagnosis.approve":false,"measurements.perform":false,"cast_drafts.edit":false});
  expect(resolve({blockOrthoDailyAdjustment:true}).permissions).toMatchObject({"sessions.record":false,"records.edit":true});
  expect(resolve({blockOrthoDiagnosisApproval:true}).permissions).toMatchObject({"records.edit":true,"plan.approve":true,"diagnosis.approve":false});
  expect(resolve({blockOrthoPlan:true}).permissions).toMatchObject({"records.edit":true,"plan.approve":false,"diagnosis.approve":true});
  expect(canReadScanner(resolve({}))).toBe(true);
  expect(canReadScanner(resolve({blockOrthoMeasurements:true}))).toBe(false);
  expect(resolve({blockOrthoMeasurements:true}).permissions["cast_drafts.edit"]).toBe(true);
  expect(resolve({blockOrthoCastDrafts:true}).permissions).toMatchObject({"measurements.perform":true,"cast_drafts.edit":false});
  expect(resolve({blockOrthoPrint:true}).permissions).toMatchObject({"reports.print":false,"reports.export":true,"presentation.create":true});
  expect(resolve({blockOrthoExport:true}).permissions).toMatchObject({"reports.print":true,"reports.export":false,"presentation.create":true});
  expect(resolve({blockOrthoExport:true,blockOrthoPrint:true}).permissions["presentation.create"]).toBe(false);
});
it.each(workspaceLimitKeys)("audits %s as a restriction, preserving unrelated flags and emergency eligibility", key=>{
  const raw = JSON.stringify({[key]:true, canViewCostPrices:true});
  expect(isolatedWorkspaceLimits({[key]:true, canViewCostPrices:false})).toBe(false);
  expect(doctorPermissionDraftDelta(raw,parseDoctorPermissions(raw))).toEqual({});
  expect(doctorPermissionDraftDelta(raw,{[key]: false})).toEqual({[key]:false});
  expect(doctorPermissionDraftDelta(raw,{[key]: "yes"})).toBeNull();
  expect(doctorPermissionAuditChanges(null,{[key]:false})).toEqual({});
  for (const flag of [true,false]) {
    const changes = doctorPermissionAuditChanges(flag ? null : raw,{[key]: flag});
    expect(changes).toEqual({[key]:flag});
    expect(auditDisplayDetails({action:"doctor.permissions.update",entity:"user",entityId:"11",
      summary:AUDIT_LABEL["doctor.permissions.update"],details:{changes}})).toEqual({[workspaceLimitLabels[key]]:flag?"تطبيق القيد":"رفع القيد"});
  }
  expect(provenDoctorRevocations(raw, JSON.stringify({[key]:true,canViewCostPrices:false}),{canViewCostPrices:false},true)).toEqual(["canViewCostPrices"]);
  expect(provenDoctorRevocations(raw, JSON.stringify({[key]:false,canViewCostPrices:true}),{[key]:false},true)).toBeNull();
});
