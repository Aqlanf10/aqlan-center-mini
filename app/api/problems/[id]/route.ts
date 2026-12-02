import { caseWriter } from "@/lib/staff-case-authority";
import { caseActionVisible,careKeys } from "@/lib/staff-care-policy";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { changePatientProblemStatus, getPatientProblemOwner } from "@/lib/db";
import { checkProblemStatus } from "@/lib/cases";
import { guardPatient, idOf, json, readBody } from "@/lib/case-route";

export const dynamic = "force-dynamic";

/** (CASE-MODEL-1) تغيير حالة مشكلة: نشطة / محلولة / غير نشطة — مُدقَّق. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = idOf((await params).id);
  if (!id) return json("رقم مشكلة غير صالح.", 400);
  const read = await readBody(request);
  if (!read.ok) return read.response;
  const status = checkProblemStatus(read.body);
  if (!status.ok) return json(status.message, 400);
  try {
    const patientId = await getPatientProblemOwner(id);
    if (!patientId) return json("لا توجد مشكلة بهذا الرقم.", 404);
    const guard = await guardPatient(patientId, true);
    if (!guard.ok) return guard.response;
    if (!caseActionVisible(guard.session,careKeys.problemsDocument)) return json("لا تملك صلاحية التحديث.",403);
    if (read.body.expectedVersion!==undefined && (typeof read.body.expectedVersion!=="string" || !/^[a-f0-9]{32}$/.test(read.body.expectedVersion))) return json("نسخة السجل غير صالحة.",400);
    const result = await changePatientProblemStatus({
      id, authorize:caseWriter(guard.session,careKeys.problemsDocument), expectedVersion:read.body.expectedVersion as string|undefined, status: status.value, actor: guard.session.username, actorRole: guard.session.role,
    });
    if (!result.ok) {
      if (result.reason === "stale") return json("تغيّرت حالة السجل؛ حدّث الملف وأعد المحاولة.",409);
      return result.reason === "not_found" ? json("لا توجد مشكلة بهذا الرقم.", 404) : json("المشكلة بهذه الحالة سلفًا.", 409);
    }
    return NextResponse.json(result.problem);
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر تحديث المشكلة. أعد المحاولة.", 500);
  }
}
