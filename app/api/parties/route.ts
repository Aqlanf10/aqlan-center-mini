import {FinanceLeafDenied,financeLeafDenied,requireFinanceLeaf,withFinanceLeaf} from "@/lib/finance-leaf-authority";
import {staffActionVisible} from "@/lib/staff-access-types";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createParty, listParties, insertAuditRow } from "@/lib/db";
import { PARTY_AUDIT_FIELDS, auditSnapshot } from "@/lib/audit-diff";
import { isPartyKind } from "@/lib/expenses";
import { labCatalogManageVisible, labDirectoryVisible,labOperationsRole } from "@/lib/staff-access-lab";
import { authorizeLabPartyWrite, LabPartyWriteDenied, labAccessDenied, labDirectoryProjection, labPartyRow, privateLabJson } from "@/lib/lab-directory-access";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const kind = new URL(request.url).searchParams.get("kind");
  try {
    return await withFinanceLeaf(session,[],false,async(client,who)=>{
      const fresh=who.session, legacy=["admin","doctor","reception","cashier","accountant"].includes(fresh.role);
      const operations=staffActionVisible(fresh,"finance.payments.view",["admin","cashier","accountant"].includes(fresh.role))
        || staffActionVisible(fresh,"inventory.references.view",["admin","doctor","reception"].includes(fresh.role));
      const manager=who.permits("finance.parties.manage"), suppliers=who.permits("finance.suppliers.view");
      const record = who.permits("finance.payables.record");
      if(!suppliers && !manager && !operations && !record)throw new FinanceLeafDenied();
      const minimal=!legacy && !manager || fresh.role==="reception";
      const balances=who.permits("finance.payables.view") && suppliers;
      const hideLabs=labOperationsRole(fresh.role) ? !labDirectoryVisible(fresh) : !balances && !legacy && !record;
      if(kind==="lab" && hideLabs)return labAccessDenied();
      const all=await listParties(isPartyKind(kind)?kind:undefined,client);
      const parties=all.filter(p=>p.kind==="lab"? !hideLabs : p.kind==="supplier"? suppliers||operations||manager||record : operations||manager||balances||record);
      const currency=parties.some(p=>p.kind==="lab") && (await labDirectoryProjection(fresh,client,"snapshot")).currency;
      return privateLabJson(parties.map(p=>{
        if(minimal || !legacy && p.kind==="lab")return {id:p.id,name:p.name,kind:p.kind,isActive:p.isActive};
        if(p.kind==="lab")return labPartyRow(p,fresh,currency);
        const seeRates=who.permits("finance.commissions.manage-rates") || who.permits("finance.commissions.view-all")
          || who.permits("finance.commissions.view-own") && p.id===who.user.partyId;
        return p.kind==="doctor" && !seeRates?{...p,commissionPercent:0}:p;
      }));
    });
  } catch(error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    return NextResponse.json({message:"تعذّر تحميل الجهات."},{status:500});
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  // نسبة العمولة تحكم ما يُصرف للأطباء شهريًا، فإنشاء الجهات وتعديلها للمدير وحده.
  if (!staffActionVisible(session,"finance.parties.manage",isAdmin(session.role))) {
    return NextResponse.json({ message: "إدارة الجهات للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const name = typeof source.name === "string" ? source.name.trim() : "";
  if (!name || name.length > 120) {
    return NextResponse.json({ message: "اكتب اسم الجهة." }, { status: 400 });
  }
  if (!isPartyKind(source.kind)) {
    return NextResponse.json({ message: "اختر نوع الجهة." }, { status: 400 });
  }

  if (source.kind === "lab" && !labCatalogManageVisible(session)) return labAccessDenied();
  const percentRaw = Number(String(source.commissionPercent ?? 0).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
  // نسبة فوق المئة أو سالبة تعني عمولة تفوق قيمة العمل نفسه — خطأ إدخال لا سياسة.
  if (!Number.isFinite(percentRaw) || percentRaw < 0 || percentRaw > 100) {
    return NextResponse.json({ message: "النسبة بين 0 و100." }, { status: 400 });
  }

  const phone = typeof source.phone === "string" && source.phone.trim()
    ? source.phone.trim().slice(0, 40) : null;
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300) : null;

  try {
    let labSession = session;
    const party = await createParty(
      { name, kind: source.kind, phone, commissionPercent: percentRaw, note },
      { actor: session.username, actorRole: session.role, reason: "إنشاء جهة" },
      async client=>{
        const who=await requireFinanceLeaf(session,client,"finance.parties.manage");
        if(source.kind==="doctor" && percentRaw!==0 && !who.permits("finance.commissions.manage-rates"))throw new FinanceLeafDenied();
        labSession=source.kind==="lab"?await authorizeLabPartyWrite(session,client):who.session;
      },
      async(client,party)=>{await insertAuditRow(client,{action:"party.create",entity:"party",entityId:party.id,entityLabel:party.name,
        details:auditSnapshot(party as unknown as Record<string,unknown>,PARTY_AUDIT_FIELDS),actor:session.username,actorRole:session.role});}
    );
    if (party.kind === "lab") return privateLabJson(labPartyRow(party, labSession, (await labDirectoryProjection(labSession)).currency), 201);
    return NextResponse.json(party, { status: 201 });
  } catch (error) {
    if(error instanceof FinanceLeafDenied)return financeLeafDenied();
    if (error instanceof LabPartyWriteDenied) return labAccessDenied();
    return NextResponse.json({ message: "تعذّر حفظ الجهة." }, { status: 500 });
  }
}
