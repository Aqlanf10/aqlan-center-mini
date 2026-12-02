import { IDEMPOTENCY_KEY_PATTERN } from "@/lib/idempotency-key";
import { caseWriter, readStaffCases } from "@/lib/staff-case-authority";
import { caseActionVisible,careKeys } from "@/lib/staff-care-policy";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { createClinicalCase } from "@/lib/db";
import { checkCaseDraft } from "@/lib/cases";
import { guardPatient, idOf, json, readBody } from "@/lib/case-route";

export const dynamic = "force-dynamic";

/** (CASE-MODEL-1) الحالات التخصصية للمريض وقائمة مشاكله وبنود خطته مرتّبةً باعتمادياتها — قراءة واحدة. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, false);
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json(await readStaffCases(guard.session,patientId,false), {headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر تحميل الحالات التخصصية.", 500);
  }
}

/** فتح حالة تخصصية (أو ربط حالة تقويمٍ قائمة بالميزات العامة عبر orthoCaseId). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, true);
  if (!guard.ok) return guard.response;
  const read = await readBody(request);
  if (!read.ok) return read.response;
  if (!caseActionVisible(guard.session,careKeys.caseCreate)) return json("لا تملك صلاحية فتح الحالة.",403);
  const key=request.headers.get("Idempotency-Key");
  if (key!==null && !IDEMPOTENCY_KEY_PATTERN.test(key)) return json("مفتاح الطلب غير صالح.",400);
  const draft = checkCaseDraft(read.body);
  if (!draft.ok) return json(draft.message, 400);
  try {
    const result = await createClinicalCase({
      ...draft.value, patientId, authorize:caseWriter(guard.session,careKeys.caseCreate,draft.value.responsiblePartyId),
      request:key ? {key,userId:guard.session.userId} : undefined, actor: guard.session.username, actorRole: guard.session.role,
    });
    if (!result.ok) {
      const messages = {
        key_conflict: ["تغيّر طلب فتح الحالة؛ حدّث الملف وراجع الحالة.",409],
        no_patient: ["لا يوجد مريض بهذا الرقم.", 404],
        bad_responsible: ["الطبيب المسؤول يجب أن يكون طبيبًا مسجّلًا.", 400],
        bad_ortho: ["حالة التقويم لا تخص هذا المريض.", 400],
        already_bridged: ["حالة التقويم هذه مربوطة من قبل.", 409],
      } as const;
      const [message, status] = messages[result.reason];
      return json(message, status);
    }
    return NextResponse.json(result.case, { status: 201 });
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر حفظ الحالة. أعد المحاولة.", 500);
  }
}
