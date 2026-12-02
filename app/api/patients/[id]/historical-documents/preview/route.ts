import {staffActionVisible} from "@/lib/staff-access-types";
import {NextResponse} from "next/server";
import {requireSession} from "@/lib/session";
import {readJsonBody} from "@/lib/http-body";
import {JSON_BODY_LIMIT_BYTES} from "@/lib/security-limits";
import {previewHistoryDocument} from "@/lib/staff-history-writes";
import {DebtRepaymentError} from "@/lib/debt-installments-db";
import {historicalDocumentError} from "@/lib/historical-document-http";
export const dynamic="force-dynamic";
export async function POST(request:Request,context:{params:Promise<{id:string}>}){
  const session=await requireSession();if(!session)return NextResponse.json({message:"سجّل الدخول من جديد."},{status:401});
  if (!staffActionVisible(session, "patients.history.record", session.role === "admin" || session.role === "reception")) return NextResponse.json({message: "لا تملك صلاحية هذه العملية."}, {status: 403});
  try{const patientId=Number((await context.params).id);if(!Number.isSafeInteger(patientId)||patientId<=0)throw new DebtRepaymentError("invalid","رقم المريض غير صالح.");
    const source=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);if(!source||typeof source!=="object"||Array.isArray(source))throw new DebtRepaymentError("invalid","طلب غير صالح.");
    if((source as Record<string,unknown>).patientId!==patientId)throw new DebtRepaymentError("invalid","هوية المريض لا تطابق الطلب.");
    return NextResponse.json(await previewHistoryDocument(session,patientId,source as Record<string,unknown>),{headers:{"Cache-Control":"no-store"}});
  }catch(error){return historicalDocumentError(error);}
}
