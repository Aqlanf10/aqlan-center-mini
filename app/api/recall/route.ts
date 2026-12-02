import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { schedulingKeys as key } from "@/lib/staff-access-clinical-full";
import { schedulingAllowed, schedulingError } from "@/lib/staff-scheduling";
import { readStaffRecall, recordStaffRecall } from "@/lib/staff-recall";
import { clinicDenied } from "@/lib/staff-clinic-authority";
import { LAPSE_OPTIONS } from "@/lib/recall";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!schedulingAllowed(session, key.recalls)) return clinicDenied();
  const requested = Number(new URL(request.url).searchParams.get("weeks") ?? 6);
  // المدة من قائمة مغلقة لا من الطلب مباشرة: رقمٌ ضخم يجعل الاستعلام يمسح الجدول كله.
  const weeks = (LAPSE_OPTIONS as readonly number[]).includes(requested) ? requested : 6;

  try {
    return NextResponse.json(await readStaffRecall(session, weeks), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return schedulingError(error, "تعذّر تحميل قائمة المتابعة.");
  }
}

/** يسجّل أن المتابعة تمّت — يُستدعى بعد فتح واتساب أو بعد المكالمة، لا قبلهما. */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!schedulingAllowed(session, key.contact)) return clinicDenied();
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const kind = typeof source.kind === "string" ? source.kind : "";
  const id = Number(source.id);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
    return NextResponse.json({ message: "رقم غير صالح." }, { status: 400 });
  }

  if (kind !== "missed" && kind !== "lapsed") return NextResponse.json({ message: "نوع غير معروف." }, { status: 400 });
  try {
    return NextResponse.json(await recordStaffRecall(session, kind, id));
  } catch (error) {
    return schedulingError(error, "تعذّر تسجيل المتابعة. أعد المحاولة.");
  }
}
