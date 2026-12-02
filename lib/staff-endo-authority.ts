import type { SessionPayload } from "./auth";
import { getPool, type DbClient } from "./db";
import { listPatientEndoWith, type EndoTreatmentView } from "./endodontics-db";
import { visibleEndoTreatment } from "./endodontics-response";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess, StaffAccessError } from "./staff-access-error";
import { endoVisible } from "./staff-care-policy";
import { withTransaction } from "./transactions";

async function admit(session:SessionPayload,patientId:number,client:DbClient,write:boolean) {
  const current=await revalidateSessionInTransaction(session,client,write ? undefined : "snapshot");
  if (!current) refuseStaffAccess("session-expired");
  if (!endoVisible(current,write)) refuseStaffAccess("forbidden");
  const lock=write ? "nowait" : "snapshot";
  if (!await canAccessPatient(current,patientId,undefined,client,lock))
    throw new StaffAccessError(404,"missing-patient","ملف المريض غير موجود.");
  const viewPlans=await canAccessPatient(current,patientId,"canViewPlans",client,lock);
  const editPlans=write && await canAccessPatient(current,patientId,"canEditPlans",client,lock);
  return {current,viewPlans,editPlans};
}

export function readStaffEndo(session:SessionPayload,patientId:number) {
  return withTransaction(getPool(),async client=>{
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {viewPlans}=await admit(session,patientId,client,false);
    const treatments=await listPatientEndoWith(client,patientId);
    return treatments.map(row=>visibleEndoTreatment(row,viewPlans));
  });
}

class EndoRefusal<T> { constructor(readonly value:T) {} }
export async function writeStaffEndo<T extends {ok:true;treatment:EndoTreatmentView}|{ok:false}>(
  session:SessionPayload,patientId:number,
  work:(client:DbClient,authority:Awaited<ReturnType<typeof admit>>)=>Promise<T>,
):Promise<T> {
  try {
    return await withTransaction(getPool(),async client=>{
      await client.query("SELECT id FROM patients WHERE id=$1 FOR UPDATE",[patientId]);
      const authority=await admit(session,patientId,client,true);
      const result=await work(client,authority);
      if (!result.ok) throw new EndoRefusal(result);
      return {...result,treatment:visibleEndoTreatment(result.treatment,authority.viewPlans)};
    });
  } catch(error) {
    if (error instanceof EndoRefusal) return error.value as T;
    throw error;
  }
}
