import type {SessionPayload} from "./auth";
import {ensureSchema,findUserByUsername,getPool,type DbClient} from "./db";
import {DEFAULT_DOCTOR_PERMISSIONS} from "./doctor-permissions";
import {revalidateSessionInTransaction} from "./session";
import {financeLeafActions} from "./staff-access-finance-leaves";
import {staffActionVisible} from "./staff-access-types";
import {withTransaction} from "./transactions";

export class FinanceLeafDenied extends Error {}
export const financeLeafDenied=()=>Response.json({message:"لا تملك صلاحية هذه العملية المالية."},{status:403,headers:{"Cache-Control":"private, no-store"}});
export async function financeLeafSession(signed:SessionPayload,client:DbClient,mode?:"snapshot"){
  const session=await revalidateSessionInTransaction(signed,client,mode);
  if(!session)throw new FinanceLeafDenied();
  const user=await findUserByUsername(session.username,client,mode);
  if(!user || user.id!==session.userId)throw new FinanceLeafDenied();
  const permits=(key:string)=>{
    const action=financeLeafActions.find(a=>a.key===key);
    return !!action && staffActionVisible(session,key,action.legacy(session.role,user.permissions??DEFAULT_DOCTOR_PERMISSIONS));
  };
  return {session,user,permits};
}
export async function requireFinanceLeaf(signed:SessionPayload,client:DbClient,key:string){
  const who=await financeLeafSession(signed,client);
  if(!who.permits(key))throw new FinanceLeafDenied();
  return who;
}
export async function withFinanceLeaf<T>(signed:SessionPayload,keys:readonly string[],write:boolean,
  work:(client:DbClient,who:Awaited<ReturnType<typeof financeLeafSession>>)=>Promise<T>){
  await ensureSchema();
  return withTransaction(getPool(),async client=>{
    if(!write)await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const mode=write?undefined:"snapshot";
    const who=await financeLeafSession(signed,client,mode);
    if(keys.length && !keys.some(who.permits))throw new FinanceLeafDenied();
    const result=await work(client,who);
    if(write){
      const final=await financeLeafSession(signed,client);
      if(keys.length && !keys.some(final.permits))throw new FinanceLeafDenied();
    }
    return result;
  });
}
