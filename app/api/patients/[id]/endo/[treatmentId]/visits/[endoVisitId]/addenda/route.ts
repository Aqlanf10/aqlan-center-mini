import { IDEMPOTENCY_KEY_PATTERN } from "@/lib/idempotency-key";
import { endoVisible } from "@/lib/staff-care-policy";
import { writeStaffEndo } from "@/lib/staff-endo-authority";
import { StaffAccessError } from "@/lib/staff-access-error";
import { NextResponse } from "next/server";
import { checkEndoAddendum } from "@/lib/endodontics";
import { addEndoAddendumOn, ENDO_ADDENDUM_MESSAGE } from "@/lib/endodontics-db";
import { guardPatient, idOf, json, readBody } from "@/lib/case-route";

export const dynamic = "force-dynamic";

/** (ENDO-2) ملحق على سجل علاج جذورٍ موقَّع — يُضاف ولا يمحو؛ يحمل كاتبه ووقته ويُدقَّق. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; treatmentId: string; endoVisitId: string }> }) {
  const { id, treatmentId: rawTreatment, endoVisitId: rawVisit } = await params;
  const patientId = idOf(id);
  const treatmentId = idOf(rawTreatment);
  const endoVisitId = idOf(rawVisit);
  if (!patientId || !treatmentId || !endoVisitId) return json("رقم غير صالح.", 400);
  const guard = await guardPatient(patientId, true);
  if (!guard.ok) return guard.response;
  if (!endoVisible(guard.session,true)) return json("لا تملك صلاحية توثيق علاج الجذور.",403);
  const read = await readBody(request);
  if (!read.ok) return read.response;
  const text = checkEndoAddendum(read.body);
  if (!text.ok) return json(text.message, 400);
  const requestKey = read.body.requestKey;
  if (typeof requestKey !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(requestKey)) return json("مفتاح إعادة محاولة الملحق غير صالح.", 400);
  try {
    const result = await writeStaffEndo(guard.session,patientId,(client,authority)=>addEndoAddendumOn(client,{
      patientId, treatmentId, endoVisitId, text: text.value, requestKey,
      actor: authority.current.username, actorRole: authority.current.role,
    }));
    if (!result.ok) return json(ENDO_ADDENDUM_MESSAGE[result.reason], result.reason === "not_found" ? 404 : ["bad_key", "bad_text"].includes(result.reason) ? 400 : 409);
    return NextResponse.json(result.treatment, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof StaffAccessError) return json(error.message,error.status);
    return json("تعذّر حفظ الملحق. أعد المحاولة.", 500);
  }
}
