import { auditDoctorWrite, DoctorAuditUnavailable } from "../lib/doctor-revocation-delivery";
import type { DbClient } from "../lib/db";

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DOCTOR_REVOCATION_SQL } from "../lib/doctor-revocation-schema";
import { provenDoctorRevocations } from "../lib/doctor-revocation";
import type { DoctorPermissions } from "../lib/doctor-permissions";

function prove(before: object, change: Partial<DoctorPermissions>, linked = true) {
  return provenDoctorRevocations(JSON.stringify(before), JSON.stringify({...before,...change}), change, linked);
}
it("keeps the runtime and registered migration identical", () => {
  expect(readFileSync("migrations/0147_doctor_revocation_evidence.sql","utf8")).toBe(DOCTOR_REVOCATION_SQL);
});
it("recognizes inherited true and explicit true, with an effective aggregate loss", () => {
  expect(provenDoctorRevocations(null, '{"canAddPatient":false}', {canAddPatient:false}, false)).toEqual(["canAddPatient"]);
  expect(prove({canViewCostPrices:true},{canViewCostPrices:false,canUploadXrays:false})).toEqual(["canUploadXrays","canViewCostPrices"]);
  expect(prove({canViewOtherDoctorsAccounts:true},{canViewOtherDoctorsAccounts:false})).toEqual(["canViewOtherDoctorsAccounts"]);
  expect(prove({canViewClinicFinance:true},{canViewOwnCommissions:false})).toEqual(["canViewOwnCommissions"]);
});
it.each([
  [{}, {canViewServicePrices:false}],
  [{canAddPatient:false}, {canAddPatient:false}],
  [{}, {canViewCostPrices:true,canAddPatient:false}],
  [{canViewOtherDoctorsAccounts:true,canViewClinicFinance:true}, {canViewOtherDoctorsAccounts:false}],
  [{canViewOtherDoctorsAccounts:true,canViewClinicRevenue:true}, {canViewOtherDoctorsAccounts:false}],
  [{canViewOtherDoctorsAccounts:true,canViewOwnCommissions:false}, {canViewOtherDoctorsAccounts:false}],
  [{canViewClinicProfits:true,canViewAdminReports:true}, {canViewClinicProfits:false}],
  [{canViewClinicRevenue:true}, {canViewClinicRevenue:false}],
  [{future:true}, {canAddPatient:false}],
  [{canViewExpenses:"pending"}, {canAddPatient:false}],
  [{}, {}],
] as [object, Partial<DoctorPermissions>][])("rejects unproved reductions %j %j", (before, change) => {
  expect(prove(before, change)).toBeNull();
});
it("requires relevant patient linkage and rejects unrelated changes to the resulting row", () => {
  expect(prove({}, {canViewXrays:false},false)).toBeNull();
  expect(prove({}, {canViewOwnCommissions:false},false)).toBeNull();
  expect(provenDoctorRevocations(null,'{"canAddPatient":false,"canViewCostPrices":true}',{canAddPatient:false},true)).toBeNull();
});

it.each([false, undefined])("does not accept unverifiable evidence storage (%s)", async ready => {
  const statements: string[] = [];
  const client = {
    release() {},
    async query<T>(sql: string) {
      statements.push(sql);
      if (sql.startsWith("LOCK TABLE audit_log")) throw Object.assign(new Error("synthetic lock"), {code:"55P03"});
      return { rows: (sql.includes("AS ready") && ready !== undefined ? [{ready}] : []) as T[] };
    },
  } satisfies DbClient;
  await expect(auditDoctorWrite(client, 42, async () => { throw new Error("unexpected ordinary write"); },
    async () => ({actorId: 1, role: "admin", keys: ["canAddPatient"]}))).rejects.toBeInstanceOf(DoctorAuditUnavailable);
  expect(statements.some(sql => sql.includes("ROLLBACK TO SAVEPOINT"))).toBe(true);
  expect(statements.some(sql => sql.includes("AS ready"))).toBe(true);
  expect(statements.some(sql => sql.includes("INSERT INTO"))).toBe(false);
});
