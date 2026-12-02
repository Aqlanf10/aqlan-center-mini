import { closeStaffReferral, referralError, referralHeaders } from "@/lib/staff-referral-authority";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * (P3-8) إغلاق الإحالة: «اكتملت» بنتيجتها أو «أُلغيت» بسببٍ مكتوب. مرةً واحدة —
 * المغلقة لا تُعاد فتحها ولا تُغلق ثانية (409).
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ message: "رقم إحالة غير صالح." }, { status: 400 });

  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await closeStaffReferral(session,id,body ?? {}), {headers:referralHeaders});
  } catch (error) { return referralError(error); }
}
