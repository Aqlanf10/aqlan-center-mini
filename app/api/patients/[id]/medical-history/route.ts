import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE, getSettings, listMedicalHistory, listVitals } from "@/lib/db";
import { deriveAlerts, normalizeMedicalHistory, reviewDue } from "@/lib/medical-history";
import { medicalPatientAllowed, medicalProfileAllows, MedicalRecordRefusal, writeMedicalRecord } from "@/lib/staff-medical-records";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const denied = () => NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const clinicalDenied = () => NextResponse.json(
  { message: "غير مصرّح لك بقراءة أو تعديل التاريخ الطبي للمريض." },
  { status: 403, headers: { "Cache-Control": "private, no-store" } },
);

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const value = Number((await context.params).id);
  return Number.isSafeInteger(value) && value > 0 && value <= 2147483647 ? value : null;
};

/**
 * (PAT-2) التاريخ الطبي المنظَّم: آخر نسخة وتنبيهاتها، ونسخٌ سابقة، وهل حان وقت المراجعة،
 * وآخر العلامات الحيوية. تُطبّق صلاحيات العرض المنفصلة ضمن نطاق ملف المريض.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (!medicalProfileAllows(session, "medical-history")) return clinicalDenied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await medicalPatientAllowed(session, patientId, "medical-history"))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403 });
  }
  try {
    const [versions, vitals, settings] = await Promise.all([
      listMedicalHistory(patientId), medicalProfileAllows(session, "vitals") ? listVitals(patientId) : [], getSettings().catch(() => null),
    ]);
    const latest = versions[0] ?? null;
    const months = Number(settings?.["clinical.medical_history_review_months"]) || 6;
    return NextResponse.json({
      latest,
      versions: versions.map((version) => ({ id: version.id, recordedAt: version.recordedAt, recordedBy: version.recordedBy })),
      alerts: latest ? deriveAlerts(latest) : [],
      review: reviewDue(latest?.recordedAt ?? null, months, clinicDateString(new Date(), CLINIC_TIME_ZONE)),
      vitals, canRecord: await medicalPatientAllowed(session, patientId, "medical-history", true),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل التاريخ الطبي." }, { status: 500 });
  }
}

/** نسخةٌ جديدة من التاريخ الطبي — لا يُعدَّل ما قبلها. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (!medicalProfileAllows(session, "medical-history", true)) return clinicalDenied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });
  if (!(await medicalPatientAllowed(session, patientId, "medical-history", true))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403 });
  }
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const parsed = normalizeMedicalHistory(body);
  if (!parsed.ok) return NextResponse.json({ message: parsed.message }, { status: 400 });
  try {
    const key = body && typeof body === "object" && "requestKey" in body ? body.requestKey : undefined;
    const saved = await writeMedicalRecord(session, patientId, {kind:"medical-history", input:parsed.value}, key);
    return NextResponse.json(saved, { status: saved.replayed ? 200 : 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof MedicalRecordRefusal) return NextResponse.json({message:error.message}, {status:error.status});
    if ((error as {code?:string})?.code === "55P03") return NextResponse.json({message:"تغيّر نطاق الزيارة. أعد تحميل الملف."},{status:409});
    return NextResponse.json({ message: "تعذّر حفظ التاريخ الطبي." }, { status: 500 });
  }
}
