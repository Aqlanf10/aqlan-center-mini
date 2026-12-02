import { stepStaffReferral, referralError, referralHeaders } from "@/lib/staff-referral-authority";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const json = (message: string, status: number) => NextResponse.json({ message }, { status });

/**
 * (REF-1) خطوةٌ في سير الإحالة الداخلية: قبول، اعتذار، حجز (ربط موعد)، إكمال (بخلاصةٍ تعود إلى
 * المحيل)، اطّلاع المحيل، إلغاء. من يفعل ماذا: `canActOnReferral` — والمسار المسموح: الخادم.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return json("انتهت الجلسة. سجّل الدخول من جديد.", 401);
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return json("رقم إحالة غير صالح.", 400);

  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return json("طلب غير صالح.", 400);
  }
  try {
    return NextResponse.json(await stepStaffReferral(session,id,body ?? {}), {headers:referralHeaders});
  } catch (error) { return referralError(error); }
}
