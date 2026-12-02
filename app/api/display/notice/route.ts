import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { schedulingKeys as key } from "@/lib/staff-access-clinical-full";
import { clinicDenied } from "@/lib/staff-clinic-authority";
import { schedulingAllowed, schedulingError } from "@/lib/staff-scheduling";
import { readStaffNotice, writeStaffNotice } from "@/lib/staff-display-notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * رسالة الاعتذار عن التأخير — مفتاح بضغطة واحدة للاستقبال.
 *
 * المرضى يصبرون على التأخير أكثر مما يصبرون على تجاهله. الشريط على التلفاز
 * («نعتذر لوجود تأخير بسيط…») يشغّله موظف الاستقبال من لوحة اليوم بضغطة، فلا
 * يحتاج أن يفتح شاشة الإعدادات ولا أن يستأذن المدير — وهو لا يغيّر شيئًا في
 * الإعدادات الحرجة: المفتاح واحد ولا يلمس المال ولا الصلاحيات.
 *
 * لذلك هذا المسار لأي طاقم مسجَّل، بعكس تعديل الإعدادات العام (للمدير وحده).
 */
export async function PATCH(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!schedulingAllowed(session, key.toggle)) return clinicDenied();
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const raw = (body as Record<string, unknown> | null)?.on;
  if (typeof raw !== "boolean") {
    return NextResponse.json({ message: "القيمة المطلوبة: on صحيح أو خطأ." }, { status: 400 });
  }
  const expected = (body as Record<string, unknown>).expectedVersion;
  if (expected !== undefined && expected !== null && typeof expected !== "string") {
    return NextResponse.json({ message: "إصدار الإشعار غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await writeStaffNotice(session, raw, expected), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return schedulingError(error, "تعذّر الحفظ. أعد المحاولة.");
  }
}

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!schedulingAllowed(session, key.notice)) return clinicDenied();
  try {
    return NextResponse.json(await readStaffNotice(session), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return schedulingError(error, "تعذّر التحميل.");
  }
}
