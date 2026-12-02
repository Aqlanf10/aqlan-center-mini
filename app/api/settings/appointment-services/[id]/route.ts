import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getAppointmentService, getPool, updateAppointmentService } from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { withTransaction } from "@/lib/transactions";
import { requireSession } from "@/lib/session";
import { readServiceInput } from "@/lib/appointment-service-input";

export const dynamic = "force-dynamic";

/**
 * تعديل خدمة — والرمز لا يُغيَّر أبدًا.
 *
 * الرمز هوية: تُشير إليه المواعيد المحجوزة والتكاملات والقواعد. والاسم العربي
 * يُحرَّر بحرّية لأنه عرضٌ لا هوية — وهذا بالضبط سبب ألّا يكون الاسم هو المفتاح.
 *
 * ولا حذف صلبًا: خدمةٌ حُجزت بها مواعيد إن مُحيت صار تاريخُ المركز يشير إلى
 * لا شيء. التعطيل يمنع الحجز الجديد ويُبقي القديم مقروءًا.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const legacy = isAdmin(session.role);
  const forbidden = () => NextResponse.json({ message: "لا تملك صلاحية هذا التغيير في خدمة المواعيد." }, { status: 403 });
  if (!await staffActionAllowed(session, "settings.appointment-services.edit", legacy)
    && !await staffActionAllowed(session, "settings.appointment-services.set-active", legacy)) return forbidden();
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم الخدمة غير صالح." }, { status: 400 });
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody<Record<string, unknown>>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  try {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
    }
    // A mixed PATCH needs both actions. Decide on the submitted fields and
    // merge into the locked current row, so a concurrent edit cannot undo a toggle.
    const changesState = Object.hasOwn(body, "isActive");
    const changesDetails = !changesState || Object.keys(body).some(key => key !== "isActive");
    return await withTransaction(getPool(), async client => {
      if (changesDetails && !await staffActionAllowed(session, "settings.appointment-services.edit", legacy, client)) return forbidden();
      if (changesState && !await staffActionAllowed(session, "settings.appointment-services.set-active", legacy, client)) return forbidden();

      const current = await getAppointmentService(id, client);
      if (!current) return NextResponse.json({ message: "الخدمة غير موجودة." }, { status: 404 });
      const parsed = readServiceInput(body, current);
      if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400 });

      const result = await updateAppointmentService(id, parsed.input, {
        actor: session.username, actorRole: session.role,
      }, client);
      return result.ok
        ? NextResponse.json(result.service)
        : NextResponse.json({ message: result.message }, { status: 400 });
    });
  } catch {
    return NextResponse.json({ message: "تعذّر حفظ الخدمة. أعد المحاولة." }, { status: 500 });
  }
}
