import {staffActionVisible} from "@/lib/staff-access-types";
import {NextResponse} from "next/server";
import {requireSession} from "@/lib/session";
import {readHistoryCommandAccess, readHistoryDocuments} from "@/lib/staff-history-reads";
import {readJsonBody} from "@/lib/http-body";
import {JSON_BODY_LIMIT_BYTES} from "@/lib/security-limits";
import {recordHistoryDocument} from "@/lib/staff-history-writes";
import {DebtRepaymentError} from "@/lib/debt-installments-db";
import {historicalDocumentError} from "@/lib/historical-document-http";
export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
export async function GET(_request:Request,context:Context){
  const session=await requireSession();if(!session)return NextResponse.json({message:"سجّل الدخول من جديد."},{status:401});
  const patientId=Number((await context.params).id);
  try{if(!Number.isSafeInteger(patientId)||patientId<=0)throw new DebtRepaymentError("invalid","رقم المريض غير صالح.");
    return NextResponse.json(new URL(_request.url).searchParams.get("view")==="commands" ? await readHistoryCommandAccess(session,patientId) : await readHistoryDocuments(session,patientId),{headers:{"Cache-Control":"no-store"}});
  }catch(error){return historicalDocumentError(error);}
}
export async function POST(request:Request,context:Context){
  const session=await requireSession();if(!session)return NextResponse.json({message:"سجّل الدخول من جديد."},{status:401});
  if (!staffActionVisible(session, "patients.history.record", session.role === "admin" || session.role === "reception")) return NextResponse.json({message: "لا تملك صلاحية هذه العملية."}, {status: 403});
  try{const patientId=Number((await context.params).id);if(!Number.isSafeInteger(patientId)||patientId<=0)throw new DebtRepaymentError("invalid","رقم المريض غير صالح.");
    const source=await readJsonBody(request,JSON_BODY_LIMIT_BYTES);if(!source||typeof source!=="object"||Array.isArray(source))throw new DebtRepaymentError("invalid","طلب غير صالح.");
    const result=await recordHistoryDocument(session,patientId,source as Record<string,unknown>);return NextResponse.json(result,{status:"replayed" in result && result.replayed?200:201});
  }catch(error){return historicalDocumentError(error);}
}
