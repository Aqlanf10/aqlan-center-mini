import type { SessionPayload } from "./auth";
import type { DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { StaffAccessError, refuseStaffAccess } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { patientMaintenanceVisible, type MaintenanceAction } from "./staff-patient-maintenance-policy";

export async function maintenanceAdmission(session:SessionPayload,key:MaintenanceAction,client:DbClient,ids:readonly number[]) {
  const current = await revalidateSessionInTransaction(session,client);
  if (!current) refuseStaffAccess("session-expired");
  if (!patientMaintenanceVisible(current,key)) refuseStaffAccess("forbidden");
  for (const id of ids) {
    if (!await canAccessPatient(current,id,undefined,client,"nowait")) throw new StaffAccessError(404,"missing-patient","ملف المريض غير موجود.");
  }
  const previousMoney = current.role === "doctor" ? !!ids[0] && await canAccessPatient(current,ids[0],"canViewPatientPayments",client,"nowait") : current.financeAccess?.viewPatientLedger !== false;
  return { money: previousMoney && staffActionVisible(current,"finance.patient-ledger.view",true), alert:staffActionVisible(current,"clinical.vitals.view",true) };
}
