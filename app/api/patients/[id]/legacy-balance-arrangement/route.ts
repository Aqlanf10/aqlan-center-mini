import { historyAccessError } from "@/lib/staff-history-access";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CLINIC_TIME_ZONE } from "@/lib/db";
import { cancelHistoryArrangement, recordHistoryArrangement, readHistoryArrangements } from "@/lib/staff-history-writes";
import { isLegacyArrangementCadence } from "@/lib/legacy-balance-arrangements";
import { isCurrency, parseAmount } from "@/lib/money";
import { clinicDateString } from "@/lib/schedule";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function idOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const patientId = idOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    return NextResponse.json(await readHistoryArrangements(session, patientId, today), {headers: {"Cache-Control": "private, no-store"}});
  } catch(error) {
    const denied=historyAccessError(error);if(denied)return denied;
    return NextResponse.json({ message: "تعذّر تحميل ترتيب الرصيد السابق." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const patientId = idOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (!isCurrency(source.currency)) {
    return NextResponse.json({ message: "اختر عملة الرصيد السابق." }, { status: 400 });
  }
  if (!isLegacyArrangementCadence(source.cadence)) {
    return NextResponse.json({ message: "اختر طريقة القسط: مع كل زيارة أو شهري." }, { status: 400 });
  }
  const installmentMinor = parseAmount(String(source.installmentAmount ?? ""), source.currency);
  if (installmentMinor === null || installmentMinor <= 0) {
    return NextResponse.json({ message: "اكتب قيمة القسط المقترح." }, { status: 400 });
  }
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  let firstDueDate: string | null = null;
  if (source.cadence === "monthly") {
    firstDueDate = typeof source.firstDueDate === "string" && DATE_PATTERN.test(source.firstDueDate)
      ? source.firstDueDate
      : today;
    if (firstDueDate < today) {
      return NextResponse.json({ message: "بداية الترتيب الشهري لا تكون قبل اليوم؛ هذا ترتيب تحصيل جديد لا إعادة كتابة للتاريخ." }, { status: 400 });
    }
  }
  const note = typeof source.note === "string" && source.note.trim()
    ? source.note.trim().slice(0, 300)
    : null;

  try {
    const result = await recordHistoryArrangement(session, {
      patientId,
      currency: source.currency,
      cadence: source.cadence,
      installmentMinor,
      firstDueDate,
      note,
      createdBy: session.username,
      today,
    });
    if (!result.ok) {
      const messages = {
        patient_not_found: "المريض غير موجود.",
        no_opening_balance: "لا يوجد رصيد سابق بهذه العملة.",
        opening_settled: "الرصيد السابق بهذه العملة مسدّد بالفعل.",
        already_active: "يوجد ترتيب تحصيل نشط لهذه العملة. ألغِه أولًا إذا أردت تغييره.",
        installment_exceeds_remaining: "قيمة القسط أكبر من المتبقي من الرصيد السابق.",
      } as const;
      const status = result.reason === "patient_not_found" || result.reason === "no_opening_balance" ? 404 : 409;
      return NextResponse.json({ message: messages[result.reason] }, { status });
    }
    return NextResponse.json(result.arrangement, { status: 201 });
  } catch(error) {
    const denied=historyAccessError(error);if(denied)return denied;
    return NextResponse.json({ message: "تعذّر إنشاء ترتيب تحصيل الرصيد السابق." }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const patientId = idOf((await params).id);
  if (!patientId) return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const arrangementId = Number(source.arrangementId);
  if (!Number.isInteger(arrangementId) || arrangementId <= 0) {
    return NextResponse.json({ message: "ترتيب الرصيد غير صالح." }, { status: 400 });
  }
  const reason = typeof source.reason === "string" ? source.reason.trim().slice(0, 300) : "";
  if (reason.length < 3) {
    return NextResponse.json({ message: "اكتب سبب إلغاء أو تغيير ترتيب القسط." }, { status: 400 });
  }
  try {
    const result = await cancelHistoryArrangement(session, {
      patientId, arrangementId, actor: session.username, reason,
    });
    if (!result.ok) {
      return NextResponse.json({
        message: result.reason === "already_cancelled" ? "هذا الترتيب ملغى مسبقًا." : "ترتيب الرصيد غير موجود.",
      }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch(error) {
    const denied=historyAccessError(error);if(denied)return denied;
    return NextResponse.json({ message: "تعذّر إلغاء ترتيب الرصيد السابق." }, { status: 500 });
  }
}
