import { NextResponse } from "next/server";
import * as dbModule from "@/lib/db";
import {
  CLINIC_TIME_ZONE,
  createIntakeForm,
  getPatient,
  getSettings,
  listTodayVisits,
  recordAudit,
  updatePatient,
  addVisit,
  arriveAppointment,
  ActiveVisitExists,
} from "@/lib/db";
import {
  buildCheckinVisitNote,
  calculateQueueEstimate,
  serializeCheckinAlerts,
  validateCheckinInput,
} from "@/lib/checkin";
import { clinicDateString } from "@/lib/schedule";
import { maskName, type PrivacyMode, averageWaitMinutes } from "@/lib/waiting-room";
import { waitingRows } from "@/lib/flow";
import { isPortalAdminPreview } from "@/lib/portal";
import { requirePortalSession } from "@/lib/portal-server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { CHECKIN_RATE_LIMIT, JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/**
 * API تسجيل الحضور وتأكيد الوصول الذاتي للمريض.
 *
 * GET:
 * 1. استعلام بالـ visitId للمتابعة الحية لتذكرة المريض على هاتفه (هل نودي عليه؟ أي كرسي؟).
 * 2. استعلام برقم الهاتف للتعرف على المريض وإرجاع إحصائيات الانتظار الحالية.
 *
 * POST:
 * استقبال استمارة الفحص الطبي وتسجيل الوصول وإصدار تذكرة الدور الفورية.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const visitIdParam = searchParams.get("visitId");
    const phoneParam = searchParams.get("phone");
    const session = (visitIdParam || phoneParam) ? await requirePortalSession() : null;
    if ((visitIdParam || phoneParam) && !session) {
      return NextResponse.json(
        { message: "سجّل الدخول إلى بوابة المريض أولًا." },
        { status: 401, headers: NO_STORE },
      );
    }

    const now = new Date();
    const [visits, settings] = await Promise.all([
      listTodayVisits(),
      getSettings(),
    ]);

    const privacy = (settings["display.privacy_mode"] === "first_only"
      ? "first_only"
      : "first_initial") as PrivacyMode;

    const waitingList = waitingRows(visits, now);
    const avgWait = averageWaitMinutes(visits);

    // متابعة تذكرة مريض محدد
    if (visitIdParam) {
      const visitId = Number(visitIdParam);
      const visit = visits.find((v) => v.id === visitId && v.patientId === session?.patientId);
      if (!visit) {
        return NextResponse.json({ message: "لم يتم العثور على التذكرة." }, { status: 404, headers: NO_STORE });
      }

      const waitingIndex = waitingList.findIndex((v) => v.visit.id === visit.id);
      const waitingAhead = waitingIndex >= 0 ? waitingIndex : 0;
      const estimate = calculateQueueEstimate(waitingAhead, avgWait);

      return NextResponse.json({
        ok: true,
        visitId: visit.id,
        patientName: maskName(visit.patientName, privacy),
        status: visit.status,
        chair: visit.chair,
        calledAt: visit.calledAt,
        waitingAhead,
        positionText: estimate.positionText,
        estimatedWaitMinutes: estimate.estimatedWaitMinutes,
      }, { headers: NO_STORE });
    }

    // استعلام برقم الجوال للترحيب بالمريض المسجل
    if (phoneParam) {
      const matched = await getPatient(session!.patientId);

      return NextResponse.json({
        ok: true,
        exists: Boolean(matched),
        patient: matched
          ? {
              id: matched.id,
              fullName: matched.fullName,
              maskedName: maskName(matched.fullName, privacy),
              patientNumber: matched.patientNumber,
              hasMedicalAlert: Boolean(matched.medicalAlert),
            }
          : null,
        stats: {
          waitingCount: waitingList.length,
          avgWaitMinutes: avgWait,
        },
      }, { headers: NO_STORE });
    }

    // معلومات عامة عن قائمة الانتظار
    return NextResponse.json({
      ok: true,
      stats: {
        waitingCount: waitingList.length,
        avgWaitMinutes: avgWait,
      },
    }, { headers: NO_STORE });
  } catch (error) {
    console.error("Checkin GET error:", error);
    return NextResponse.json({ message: "تعذّر جلب بيانات الانتظار." }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(request: Request) {
  const session = await requirePortalSession();
  if (!session) {
    return NextResponse.json(
      { message: "سجّل الدخول إلى بوابة المريض أولًا. للمريض الجديد يرجى مراجعة الاستقبال أو طلب موعد." },
      { status: 401, headers: NO_STORE },
    );
  }
  if (isPortalAdminPreview(session)) {
    return NextResponse.json(
      { message: "هذا عرضٌ إداري للقراءة فقط باسم الموظف — لا يُسجَّل حضور ذاتي باسم المريض." },
      { status: 403, headers: NO_STORE },
    );
  }
  /* (P2/S10) حدّ معدل موزّع لكل مريض بوابة — تسجيل وصول متكرر آليًا هو
     إساءة/استطلاع لا مريض. */
  const limit = await consumeSecurityLimit({
    scope: "checkin",
    identifier: String(session.patientId),
    maximum: CHECKIN_RATE_LIMIT.maximum,
    windowMinutes: CHECKIN_RATE_LIMIT.windowMinutes,
    headers: request.headers,
  });
  if (!limit.allowed) {
    return NextResponse.json(
      { message: "طلبات كثيرة. أعد المحاولة بعد قليل." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, limit.retryAfterSeconds)) } },
    );
  }
  let body: unknown;
  try {
    /* (P2/S8) استمارة طبية محدودة الحجم — JSON بلا حد باب DoS. */
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "private, no-store");
      return bounded;
    }
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE });
  }

  const validation = validateCheckinInput(body);
  if (!validation.ok) {
    return NextResponse.json({ message: validation.message }, { status: 400, headers: NO_STORE });
  }
  const input = validation.value;

  try {
    const now = new Date();
    const [settings, todayVisits, patient] = await Promise.all([
      getSettings(),
      listTodayVisits(),
      getPatient(session.patientId),
    ]);

    const privacy = (settings["display.privacy_mode"] === "first_only"
      ? "first_only"
      : "first_initial") as PrivacyMode;

    // 1. التحقق من وجود ملف المريض وتحديث التنبيه الطبي إن لزم
    if (!patient) {
      return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404, headers: NO_STORE });
    }

    const newAlert = serializeCheckinAlerts(input, patient.medicalAlert);
    if (newAlert && newAlert !== patient.medicalAlert) {
      await updatePatient(patient.id, { medicalAlert: newAlert });
      patient.medicalAlert = newAlert;
    }

    // 2. حفظ الاستمارة الصحية في جدول الاستمارات الرقمية
    const intakeNoteParts = [
      input.complaintNote ? `الشكوى: ${input.complaintNote}` : null,
      input.habits?.smoking ? "مدخن" : null,
      input.habits?.khat ? "مستهلك قات" : null,
    ].filter(Boolean);

    await createIntakeForm(patient.id, {
      conditions: input.conditions,
      allergies: input.allergies ?? null,
      medications: input.medications ?? null,
      emergencyName: input.emergencyName ?? null,
      emergencyPhone: input.emergencyPhone ?? null,
      note: intakeNoteParts.join(" | ") || null,
    });

    // 3. التحقق هل المريض لديه زيارة قائمة اليوم وإعادة استخدام القائمة دون استعلامات مكررة
    let currentVisits = todayVisits;
    const activeVisit = currentVisits.find(
      (v) =>
        v.patientId === patient.id &&
        (v.status === "waiting" || v.status === "called" || v.status === "in_chair"),
    );

    let finalVisit = activeVisit;

    if (!finalVisit) {
      // استعلام مركّز لموعد هذا المريض اليوم فقط بدلاً من جلب جدول العيادة كله
      const todayStr = clinicDateString(now, CLINIC_TIME_ZONE);
      let focusedLookup: typeof dbModule.findPatientBookedAppointmentOnDate | undefined;
      try {
        focusedLookup = dbModule.findPatientBookedAppointmentOnDate;
      } catch {
        focusedLookup = undefined;
      }
      const bookedAppt = typeof focusedLookup === "function"
        ? await focusedLookup(patient.id, todayStr)
        : (await dbModule.listAppointmentsByDate(todayStr)).find(
            (a) => a.patientId === patient.id && a.status === "booked",
          ) ?? null;

      if (bookedAppt) {
        await arriveAppointment(bookedAppt.id, { actor: "تسجيل الوصول الذاتي", actorRole: "patient" });
        currentVisits = await listTodayVisits();
        finalVisit = currentVisits.find((v) => v.appointmentId === bookedAppt.id);
      }

      // إذا لم يكن له موعد أو لم تُنشأ الزيارة عبر arriveAppointment:
      if (!finalVisit) {
        const visitNote = buildCheckinVisitNote(input);
        try {
          finalVisit = await addVisit({
            patientName: patient.fullName,
            patientPhone: patient.phone,
            note: visitNote,
            patientId: patient.id,
          });
          if (finalVisit) {
            currentVisits = [...currentVisits, finalVisit];
          }
        } catch (error) {
          /* (LIVE-4) سُجّل وصوله من جهازٍ آخر في اللحظة نفسها — تُعرض زيارته القائمة لا خطأ. */
          if (!(error instanceof ActiveVisitExists)) throw error;
          currentVisits = await listTodayVisits();
          finalVisit = currentVisits.find((visit) => visit.id === error.visitId);
        }
      }
    }

    // 4. تدقيق وسجل النظام
    await recordAudit({
      action: "portal.intake",
      entity: "patient",
      entityId: patient.id,
      details: {
        complaint: input.complaintId,
        hasConditions: input.conditions.length > 0,
        visitId: finalVisit?.id,
      },
      actor: `تسجيل الحضور الذاتي: ${patient.fullName}`,
    });

    // 5. حساب إحصائيات الدور من القائمة المحمّلة/المحدّثة دون إعادة استعلام
    const waitingList = waitingRows(currentVisits, now);
    const waitingIndex = finalVisit ? waitingList.findIndex((v) => v.visit.id === finalVisit.id) : -1;
    const waitingAhead = waitingIndex >= 0 ? waitingIndex : 0;
    const avgWait = averageWaitMinutes(currentVisits);
    const estimate = calculateQueueEstimate(waitingAhead, avgWait);

    return NextResponse.json(
      {
        ok: true,
        visitId: finalVisit?.id,
        patientId: patient.id,
        patientNumber: patient.patientNumber,
        fullName: patient.fullName,
        maskedName: maskName(patient.fullName, privacy),
        queuePosition: waitingAhead + 1,
        waitingAhead,
        positionText: estimate.positionText,
        estimatedWaitMinutes: estimate.estimatedWaitMinutes,
        status: finalVisit?.status ?? "waiting",
        chair: finalVisit?.chair ?? null,
      },
      { status: 201, headers: NO_STORE },
    );
  } catch (error) {
    console.error("Checkin POST error:", error);
    return NextResponse.json({ message: "تعذّر إتمام التسجيل الذاتي." }, { status: 500, headers: NO_STORE });
  }
}
