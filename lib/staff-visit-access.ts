import type { SessionPayload } from "./auth";
import { findUserByUsername, getPool, listTodayVisitsWith, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { StaffAccessError, refuseStaffAccess } from "./staff-access-error";
import { visitAllowed, visitKeys } from "./staff-visit-policy";
import { withTransaction } from "./transactions";

const missing = () => new StaffAccessError(404,"visit-outside-scope","الزيارة أو ملف المريض غير متاح.");
async function identity(session:SessionPayload,client:DbClient,key:string,read=false) {
  const current = await revalidateSessionInTransaction(session,client,read ? "snapshot" : undefined);
  if (!current) refuseStaffAccess("session-expired");
  if (!visitAllowed(current,key) || (current.role === "doctor" && !current.partyId)) refuseStaffAccess("forbidden");
  return current;
}
export function visitCreationGuard(session:SessionPayload) {
  return async (client:DbClient, patientId:number|null, doctorId:number|null) => {
    const current=await identity(session,client,visitKeys.create);
    if (current.role === "doctor" && current.partyId !== doctorId) throw missing();
    if (patientId && !await canAccessPatient(current,patientId,undefined,client,"nowait")) throw missing();
    if (doctorId && !(await client.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active FOR SHARE NOWAIT",[doctorId])).rows.length) throw missing();
  };
}
export function visitMutationGuard(session:SessionPayload, key:string, id:number, targetPatientId?:number) {
  return async (client:DbClient) => {
    const {rows:[row]}=await client.query<{patient_id:number|null; doctor_id:number|null}>("SELECT patient_id,doctor_id FROM visits WHERE id=$1 FOR UPDATE",[id]);
    const current=await identity(session,client,key);
    if (!row || (current.role === "doctor" && row.doctor_id !== current.partyId
      && (!row.patient_id || !await canAccessPatient(current,row.patient_id,undefined,client,"nowait")))) throw missing();
    if (targetPatientId && !await canAccessPatient(current,targetPatientId,undefined,client,"nowait")) throw missing();
  };
}
export async function readStaffVisitQueue(session:SessionPayload) {
  return withTransaction(getPool(),async client=>{
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current=await identity(session,client,visitKeys.view,true);
    const user=current.role==="doctor" ? await findUserByUsername(current.username,client,"snapshot") : null;
    const provider=current.role==="doctor" && !user?.permissions?.canViewAllPatients ? current.partyId! : null;
    const visits=await listTodayVisitsWith(client,provider);
    return visitAllowed(current,visitKeys.notes) ? visits : visits.map(visit=>({...visit,note:null}));
  });
}
