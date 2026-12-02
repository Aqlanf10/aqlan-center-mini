import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { listPatientReferrals } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { referralActions, referralClinicianRole } from "@/lib/staff-access-referrals";
import { issueStaffReferral, referralError, referralHeaders } from "@/lib/staff-referral-authority";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

function patientIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** (P3-8) إحالات المريض — يراها كل من يملك الوصول إلى ملفه. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const patientId = patientIdOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم مريض غير صالح." }, { status: 400 });
  if (!referralClinicianRole(session.role) || !await staffActionAllowed(session,referralActions.view,true)
    || !(await canAccessPatient(session, patientId).catch(() => false))) {
    return NextResponse.json({ message: "غير مصرّح لك بملف هذا المريض." }, { status: 403 });
  }
  try {
    return NextResponse.json(await listPatientReferrals(patientId), { headers: referralHeaders });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الإحالات." }, { status: 500 });
  }
}

/**
 * (P3-8) إصدار إحالة: خطابٌ باسم طبيبٍ سريري — الطبيب، أو مديرٌ مرتبط بجهة طبيب
 * (الفحص المركزي نفسه الذي يحرس الوصفات). الاستقبال يسجّل النتيجة ولا يصدر الخطاب.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  const patientId = patientIdOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم مريض غير صالح." }, { status: 400 });

  if (!referralClinicianRole(session.role) || !await staffActionAllowed(session,referralActions.issue,true))
    return NextResponse.json({message:"خطاب الإحالة يصدره الطبيب المعالج."},{status:403,headers:referralHeaders});
  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  try {
    const referral = await issueStaffReferral(session,patientId,body ?? {},request.headers.get("Idempotency-Key"));
    return NextResponse.json(referral,{status:201,headers:referralHeaders});
  } catch (error) { return referralError(error); }
}
