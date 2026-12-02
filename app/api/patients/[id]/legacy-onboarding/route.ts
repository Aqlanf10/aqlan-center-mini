import { historyAccessError } from "@/lib/staff-history-access";
import { NextResponse } from "next/server";
import { readHistoryOnboarding } from "@/lib/staff-history-reads";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** (P1-A) قائمة تهيئة مريض التقويم السابق — قراءةٌ فقط، بلا مبالغ. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const patientId = Number((await context.params).id);
  const requestedCase = new URL(request.url).searchParams.get("caseId");
  const caseId = requestedCase === null ? undefined : Number(requestedCase);
  if (!Number.isSafeInteger(patientId) || patientId <= 0
    || caseId !== undefined && (!Number.isSafeInteger(caseId) || caseId <= 0)) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await readHistoryOnboarding(session, patientId, caseId), {headers: {"Cache-Control": "private, no-store"}});
  } catch (error) {
    const denied = historyAccessError(error); if (denied) return denied;
    return NextResponse.json({ message: "تعذّر تحميل تهيئة الحالة السابقة." }, { status: 500 });
  }
}
