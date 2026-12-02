import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  addWaitingEntry,
} from "@/lib/db";
import { clinicOperationsRole } from "@/lib/staff-access-ops";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { inStaffPatientScope } from "@/lib/staff-clinic-authority";
import { waitingForbidden, waitingAssignment, writePatientWaitingAction } from "@/lib/staff-waiting-action";
import { rosterVisible, waitingRosterKeys } from "@/lib/staff-waiting-roster-policy";
import { readWaitingRoster } from "@/lib/staff-waiting-roster";
import { StaffAccessError } from "@/lib/staff-access-error";
import {
  PERIODS, SHIFTS, URGENCIES, normalizeWeekdays,
  type PreferredPeriod, type PreferredShift, type WaitingUrgency,
} from "@/lib/waiting-list";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{1,2}:\d{2}$/;

/**
 * قائمة الانتظار — من لم يجد موعدًا.
 *
 * المحرّك يرفض الحجز حين يمتلئ اليوم. والرفض بلا وجهةٍ يعني مريضًا ضاع: يُغلق
 * الهاتف، ثم يُلغي غيرُه موعده بعد ساعتين فيبقى الكرسي فارغًا ولا أحد يعرف من
 * يُنادى. فهذه الواجهة هي الجانب الآخر من الحارس.
 *
 * ومعاملاتُ المكان الشاغر (`date` و`time` و`serviceId` و`appointmentId`) تحوّلها
 * إلى **ترشيح**: والمطابقة تجري في `lib/waiting-list-match` — منطقٌ واحد يشترك
 * فيه كلُّ بابٍ يفتح مكانًا، لا نسخةٌ في كلّ شاشة.
 */
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  if (!rosterVisible(session,waitingRosterKeys.view)) return waitingForbidden();
  const params = new URL(request.url).searchParams;
  try {
    const date = params.get("date") ?? "", time = params.get("time") ?? "";
    const positive = (name:string) => {
      const value=Number(params.get(name)); return Number.isSafeInteger(value) && value>0 ? value : null;
    };
    const slot = DATE_PATTERN.test(date) && TIME_PATTERN.test(time) ? {
      date,time,durationMinutes:positive("durationMinutes"),serviceId:positive("serviceId"),
      doctorId:positive("doctorId"),appointmentId:positive("appointmentId"),
    } : undefined;
    const {entries,history,match} = await readWaitingRoster(session, {
      includeResolved:params.get("includeResolved")==="1",withHistory:params.get("withHistory")==="1",slot,
    });
    if (!match) return NextResponse.json({ entries, history });
    return NextResponse.json({
      entries,
      history,
      slot: match.slot,
      examined: match.examined,
      candidates: match.candidates.map((candidate) => ({
        ...candidate.entry, matchFacts: candidate.facts, matchReason: candidate.reason,
      })),
    });
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message}, {status:error.status});
    return NextResponse.json({ message: "تعذّر تحميل قائمة الانتظار." }, { status: 500 });
  }
}

/**
 * إضافةُ منتظر.
 *
 * والجلسةُ وحدها ليست تفويضًا: من لا يملك فتح ملفّ المريض لا يُدخله صفَّ انتظار
 * ولا يقرأ اسمه من ردّ التكرار. فالحارس هنا هو `canAccessPatient` نفسه الذي
 * يحمي الملفّ الطبيّ — لا فحصُ «هل معه جلسة».
 */
export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  if (!await staffActionAllowed(session, "waiting.entries.create", clinicOperationsRole(session.role))) return waitingForbidden();

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const integer = (key: string): number | null => {
    const value = Number(body[key]);
    return Number.isInteger(value) && value > 0 ? value : null;
  };
  const text = (key: string): string | null => {
    const value = body[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };

  const patientId = Number(body.patientId);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "اختر المريض أولًا." }, { status: 400 });
  }
  if (!(await inStaffPatientScope(session, patientId))) {
    return NextResponse.json({ message: "لا تملك صلاحية على ملفّ هذا المريض." }, { status: 403 });
  }

  const period = text("preferredPeriod") ?? "any";
  const urgency = text("urgency") ?? "normal";
  const shift = text("preferredShift") ?? "any";
  if (!PERIODS.includes(period as PreferredPeriod)) {
    return NextResponse.json({ message: "الفترة المفضّلة غير معروفة." }, { status: 400 });
  }
  if (!URGENCIES.includes(urgency as WaitingUrgency)) {
    return NextResponse.json({ message: "درجة الإلحاح غير معروفة." }, { status: 400 });
  }
  if (!SHIFTS.includes(shift as PreferredShift)) {
    return NextResponse.json({ message: "الوردية المفضّلة غير معروفة." }, { status: 400 });
  }

  /* الأيام المفضّلة: قيمةٌ خارج ١..٧ تُرفض ولا تُسقَط صامتةً — إسقاطُها يحفظ
     تفضيلًا غير الذي كتبه الموظّف ثم يُنادى المريض في يومٍ لا يأتي فيه. */
  const days = body.preferredDays === undefined
    ? [] : normalizeWeekdays(body.preferredDays);
  if (days === null) {
    return NextResponse.json({ message: "أيام الأسبوع المفضّلة غير صالحة." }, { status: 400 });
  }

  try {
    return await writePatientWaitingAction(session, "waiting.entries.create", patientId, null, async (client,current) => {
      const assigned=await waitingAssignment(client,current,integer("doctorId"),integer("serviceId"));
      if (assigned.response) return assigned.response;
      const result = await addWaitingEntry({
        patientId,
        serviceId: integer("serviceId"),
        doctorId: assigned.doctorId,
        earliestDate: text("earliestDate"),
        latestDate: text("latestDate"),
        preferredPeriod: period as PreferredPeriod,
        preferredShift: shift as PreferredShift,
        preferredDays: days,
        sameDayAvailable: body.sameDayAvailable === undefined
          ? true : body.sameDayAvailable !== false,
        urgency: urgency as WaitingUrgency,
        durationMinutes: body.durationMinutes == null ? null : Number(body.durationMinutes),
        note: text("note"),
      }, { actor: session.username, actorRole: session.role }, client);

      if (!result.ok) return NextResponse.json({ message: result.message }, { status: 409 });
      const { id, status } = result.entry;
      return NextResponse.json(clinicOperationsRole(session.role) ? result.entry : { id, status }, { status: 201 });
    });
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({message:error.message}, {status:error.status});
    return NextResponse.json({ message: "تعذّر حفظ الانتظار. أعد المحاولة." }, { status: 500 });
  }
}
