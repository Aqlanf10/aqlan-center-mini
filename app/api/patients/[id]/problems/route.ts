import { caseWriter, readStaffCases } from "@/lib/staff-case-authority";
import { caseActionVisible,careKeys } from "@/lib/staff-care-policy";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { createPatientProblem } from "@/lib/db";
import { checkProblemDraft } from "@/lib/cases";
import { guardPatient, idOf, json, readBody } from "@/lib/case-route";

export const dynamic = "force-dynamic";

/** (CASE-MODEL-1) قائمة مشاكل المريض. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, false);
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json((await readStaffCases(guard.session,patientId,true)).problems,{headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر تحميل قائمة المشاكل.", 500);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, true);
  if (!guard.ok) return guard.response;
  if (!caseActionVisible(guard.session,careKeys.problemsDocument)) return json("لا تملك صلاحية توثيق المشاكل.",403);
  const read = await readBody(request);
  if (!read.ok) return read.response;
  const draft = checkProblemDraft(read.body);
  if (!draft.ok) return json(draft.message, 400);
  try {
    const result = await createPatientProblem({
      ...draft.value, patientId, authorize:caseWriter(guard.session,careKeys.problemsDocument), actor: guard.session.username, actorRole: guard.session.role,
    });
    if (!result.ok) {
      return result.reason === "no_patient"
        ? json("لا يوجد مريض بهذا الرقم.", 404)
        : json("الحالة المختارة لا تخص هذا المريض.", 400);
    }
    return NextResponse.json(result.problem, { status: 201 });
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر حفظ المشكلة. أعد المحاولة.", 500);
  }
}
