import {financeLeafSession,withFinanceLeaf} from "./finance-leaf-authority";
import type {DbClient} from "./db";
import type {SessionPayload} from "./auth";

export type CommissionViewer =
  | { kind: "all" }
  | { kind: "own"; partyId: number | null }
  | { kind: "denied"; status: 403; message: string };

export async function commissionViewerOn(who:Awaited<ReturnType<typeof financeLeafSession>>,client:DbClient):Promise<CommissionViewer>{
  if(who.permits("finance.commissions.view-all"))return {kind:"all"};
  if(who.permits("finance.commissions.view-own") && who.user.partyId){
    const {rows}=await client.query("SELECT id FROM parties WHERE id=$1 AND kind='doctor' AND is_active",[who.user.partyId]);
    if(rows.length)return {kind:"own",partyId:who.user.partyId};
  }
  return {kind:"denied",status:403,message:"غير مصرح لك بالاطلاع على كشف العمولات."};
}
export async function resolveCommissionViewer(session:SessionPayload):Promise<CommissionViewer>{
  return withFinanceLeaf(session,[],false,(client,who)=>commissionViewerOn(who,client));
}
