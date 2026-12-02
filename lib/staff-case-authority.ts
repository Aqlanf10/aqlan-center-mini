import type { SessionPayload } from "./auth";
import { getPool, listCasePlanItems, listPatientCases, listPatientProblems, type CasePlanItem, type DbClient } from "./db";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { refuseStaffAccess, StaffAccessError } from "./staff-access-error";
import { staffActionVisible } from "./staff-access-types";
import { careKeys, caseActionVisible } from "./staff-care-policy";
import { withTransaction } from "./transactions";

export async function authorizeClinicalPatient(session:SessionPayload,client:DbClient,id:number,read:boolean) {
  const current=await revalidateSessionInTransaction(session,client,read ? "snapshot" : undefined);
  if (!current) refuseStaffAccess("session-expired");
  if (current.role==="doctor") {
    const active=await client.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active"+(read ? "" : " FOR SHARE NOWAIT"),[current.partyId]);
    if (!active.rowCount) refuseStaffAccess("forbidden");
  }
  if (!await canAccessPatient(current,id,undefined,client,read ? "snapshot" : "nowait"))
    throw new StaffAccessError(404,"missing-patient","ملف المريض غير موجود.");
  return current;
}

export function caseWriter(session:SessionPayload,key:string,responsible?:number|null) {
  return async (client:DbClient,id:number) => {
    const current=await authorizeClinicalPatient(session,client,id,false);
    if (!caseActionVisible(current,key)) refuseStaffAccess("forbidden");
    if (responsible && current.role==="doctor" && responsible!==current.partyId) refuseStaffAccess("forbidden");
  };
}

function clinicalItem(item:CasePlanItem) {
  const {id,planId,planTitle,serviceName,category,toothCode,surfaces,status,doctorName,caseId,priority,sortOrder}=item;
  return {id,planId,planTitle,serviceName,category,toothCode,surfaces,status,doctorName,caseId,priority,sortOrder};
}

export function readStaffCases(session:SessionPayload,id:number,problemsOnly:boolean) {
  return withTransaction(getPool(),async client=>{
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const current=await authorizeClinicalPatient(session,client,id,true);
    if (!["admin","doctor","reception"].includes(current.role)) refuseStaffAccess("forbidden");
    const showProblems=caseActionVisible(current,careKeys.problemsView);
    if (problemsOnly && !showProblems) refuseStaffAccess("forbidden");
    const problems=showProblems ? await listPatientProblems(id,client) : [];
    if (problemsOnly) return {problems};
    const planVisible=await canAccessPatient(current,id,"canViewPlans",client,"snapshot");
    const money = staffActionVisible(current,"finance.patient-ledger.view",true) && (current.role==="doctor"
      ? await canAccessPatient(current,id,"canViewPatientPayments",client,"snapshot") : current.financeAccess?.viewPatientLedger!==false);
    const cases=await listPatientCases(id,client);
    const plan=planVisible ? await listCasePlanItems(id,client) : {items:[],dependencies:[]};
    return {problems,planVisible,cases:planVisible ? cases : cases.map(row=>({...row,itemsTotal:0,itemsDone:0})),
      items:money ? plan.items : plan.items.map(clinicalItem),dependencies:plan.dependencies};
  });
}
