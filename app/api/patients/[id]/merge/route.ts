import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { mergeDuplicatePatient } from "@/lib/db";
import { maintenanceKeys, patientMaintenanceVisible } from "@/lib/staff-patient-maintenance-policy";
import { maintenanceAdmission } from "@/lib/staff-patient-maintenance";
import { StaffAccessError } from "@/lib/staff-access-error";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * (P2-7) دمج ملفٍّ مكرَّر في هذا الملف — المدير وحده.
 *
 * التأكيد برقم الملف المكرَّر نفسه مرتين (يُكتب ثم يُطابَق)، لأن الدمج يحذف ذلك الملف
 * بعد نقل كل ما فيه. والخادم يرفض المصدر ذا الأثر المالي، ويتراجع بالدمج كله عند أي
 * تعارض — لا دمج نصفيّ.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!patientMaintenanceVisible(session,maintenanceKeys.merge)) {
    return NextResponse.json({ message: "لا تملك صلاحية دمج الملفات." }, { status: 403 });
  }
  const { id: rawId } = await context.params;
  const targetId = Number(rawId);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const duplicateNumber = typeof source.duplicatePatientNumber === "string" ? source.duplicatePatientNumber.trim() : "";
  const confirmNumber = typeof source.confirmDuplicateNumber === "string" ? source.confirmDuplicateNumber.trim() : "";
  const reason = typeof source.reason === "string" && source.reason.trim() ? source.reason.trim().slice(0, 300) : null;
  if (!duplicateNumber) {
    return NextResponse.json({ message: "اكتب رقم الملف المكرر." }, { status: 400 });
  }
  if (confirmNumber.toUpperCase() !== duplicateNumber.toUpperCase()) {
    return NextResponse.json({ message: "أعد كتابة رقم الملف المكرر نفسه للتأكيد." }, { status: 400 });
  }

  try {
    let projection = { money:false, alert:false };
    const result = await mergeDuplicatePatient(duplicateNumber, targetId, {
      actor: session.username, actorRole: session.role, reason,
      authorize: async (client, ids) => { projection = await maintenanceAdmission(session,maintenanceKeys.merge,client,ids); },
    });
    if (!result.ok) {
      const messages: Record<typeof result.reason, [string, number]> = {
        same_patient: ["لا يُدمج الملف في نفسه.", 400],
        not_found: ["لا يوجد ملف بهذا الرقم.", 404],
        source_has_financial_history: [
          "الملف المكرر له أثر مالي (دفعات أو حركات مخزون أو رصيد افتتاحي أو سجل مالي سابق، ولو كان مسدّدًا بالكامل). لا يمكن نقل هذه السجلات بالدمج. راجع الملفين واختيار الملف الأساسي قبل المحاولة.",
          409,
        ],
        conflict: ["تعارضٌ يمنع الدمج (سجلٌّ لا يتكرر لكل مريض موجودٌ في الملفين). لم يُغيَّر شيء.", 409],
      };
      const [message, status] = messages[result.reason];
      return NextResponse.json({ message, counts: projection.money ? result.counts ?? {} : {} }, { status });
    }
    return NextResponse.json({
      message: `دُمج الملف ${duplicateNumber} في ملف «${result.target.fullName}» وحُذف المكرر.`,
      moved: projection.money ? result.moved : {},
      patient: projection.alert ? result.target : {...result.target, medicalAlert:null},
    });
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message}, {status:error.status});
    return NextResponse.json({ message: "تعذّر دمج الملفين. أعد المحاولة." }, { status: 500 });
  }
}
