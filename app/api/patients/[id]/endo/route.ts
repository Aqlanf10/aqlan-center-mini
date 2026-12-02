import { endoVisible } from "@/lib/staff-care-policy";
import { writeStaffEndo, readStaffEndo } from "@/lib/staff-endo-authority";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { checkEndoTreatmentDraft } from "@/lib/endodontics";
import { openEndoTreatmentOn, OPEN_ENDO_MESSAGE } from "@/lib/endodontics-db";
import { guardPatient, idOf, json, readBody } from "@/lib/case-route";

export const dynamic = "force-dynamic";

/** (ENDO-2) نوبات علاج الجذور للمريض — القراءة لمن يملك الوصول إلى ملفه (العزل المركزي نفسه). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, false);
  if (!guard.ok) return guard.response;
  try {
    return NextResponse.json({ treatments: await readStaffEndo(guard.session,patientId) },{headers:{"Cache-Control":"private, no-store"}});
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر تحميل علاج الجذور.", 500);
  }
}

/** فتح نوبة علاج جذور لسنٍّ داخل حالةٍ تخصصية — الطبيب والمدير. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const patientId = idOf((await params).id);
  if (!patientId) return json("رقم مريض غير صالح.", 400);
  const guard = await guardPatient(patientId, true);
  if (!guard.ok) return guard.response;
  if (!endoVisible(guard.session,true)) return json("لا تملك صلاحية توثيق علاج الجذور.",403);
  const read = await readBody(request);
  if (!read.ok) return read.response;
  const draft = checkEndoTreatmentDraft(read.body);
  if (!draft.ok) return json(draft.message, 400);
  try {
    const result = await writeStaffEndo(guard.session,patientId,(client,authority)=>openEndoTreatmentOn(client,{
      patientId, ...draft.value, actor: authority.current.username, actorRole: authority.current.role,
    }));
    if (!result.ok) {
      const status = result.reason === "no_patient" ? 404 : result.reason === "bad_tooth" || result.reason === "bad_case" ? 400 : 409;
      return json(OPEN_ENDO_MESSAGE[result.reason], status);
    }
    return NextResponse.json(result.treatment, { status: 201 });
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر فتح علاج الجذور. أعد المحاولة.", 500);
  }
}
