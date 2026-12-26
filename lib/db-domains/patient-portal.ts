import { confirmVerdict, toPortalAppointment, type IntakeAnswers, type PortalAppointmentView } from "../portal";
import { ensureSchema, getPool, patientLedger, recordAudit } from "../db";

// ─── بوابة المريض ────────────────────────────────────────────────────────────


/**
 * (0172_patient_portal_security) أُلغي مسار الدخول القديم برقم الملف والهاتف نهائيًا بلا أي استثناء طوارئ؛
 * يُعاد `null` دائمًا حتى لا يعبر أي نداء داخلي قديم من غير مصادقة اسم المستخدم وكلمة المرور في `lib/portal-security.ts`.
 */
export async function portalLogin(
  phone: string,
  patientNumber: string,
): Promise<{ patient: { id: number; patientNumber: string; fullName: string } } | null> {
  await ensureSchema();
  void phone;
  void patientNumber;
  return null;
}

/**
 * محاولات دخول البوابة الخاطئة على هاتفٍ ما خلال نافذة الحد.
 *
 * تُقرأ من سجل التدقيق نفسه — فالرقم لا يُخزَّن مرة ثانية ولا يظهر كاملًا في
 * أي سطر، ويُقاس ببصمة sha256 لآخر تسع خانات فقط. ومع العدد أقدمُ محاولة:
 * من تتجاوز محاولاته الحد لا يُفَك قفلُه إلا بانقضاء النافذة عن أقدمها.
 */
export async function portalLoginFailures(
  phoneHash: string,
  sinceIso: string,
): Promise<{ count: number; oldestIso: string | null }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ c: string; oldest: Date | null }>(
    `SELECT count(*)::text AS c, min(created_at) AS oldest FROM audit_log
      WHERE action = 'portal.login'
        AND details ->> 'ok' = 'false'
        AND details ->> 'phone_fingerprint' = $1
        AND created_at >= $2::timestamptz`,
    [phoneHash, sinceIso],
  );
  return {
    count: Number(rows[0]?.c ?? 0),
    oldestIso: rows[0]?.oldest ? rows[0].oldest.toISOString() : null,
  };
}

/**
 * مواعيد المريض القادمة كما تراها البوابة.
 *
 * الاستعلام نفسه يُقيَّد بـ patient_id — لا معرّف مريض من العميل أصلًا، فلا مجال
 * لمرضى غير. المحلّي بالتوقيت الخاص بالعيادة لا الخادم.
 */
export async function portalUpcomingAppointments(
  patientId: number,
  today: string,
  limit = 10,
): Promise<PortalAppointmentView[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; scheduled_date: Date; scheduled_time: string; duration_minutes: number;
    appointment_type: string | null; note: string | null; status: string;
    patient_confirmed_at: Date | null;
  }>(
    `SELECT id, scheduled_date, scheduled_time, duration_minutes, appointment_type, note,
            status, patient_confirmed_at
       FROM appointments
      WHERE patient_id = $1
        AND scheduled_date >= $2::date
        AND status = 'booked'
      ORDER BY scheduled_date, scheduled_time
      LIMIT $3`,
    [patientId, today, limit],
  );
  return rows.map((row) => toPortalAppointment(
    {
      id: row.id,
      scheduledDate: `${row.scheduled_date.getFullYear()}-${String(row.scheduled_date.getMonth() + 1).padStart(2, "0")}-${String(row.scheduled_date.getDate()).padStart(2, "0")}`,
      scheduledTime: String(row.scheduled_time).slice(0, 5),
      durationMinutes: row.duration_minutes,
      appointmentType: row.appointment_type,
      note: row.note,
      status: row.status,
    },
    row.patient_confirmed_at ? row.patient_confirmed_at.toISOString() : null,
    today,
  ));
}

/**
 * تأكيد حضور موعد — من جلسة المريض حصرًا.
 *
 * الملكية والحالة والتاريخ كلها داخل SQL نفسه: موعدُ غيره، أو موعدُ ملغى، أو
 * موعدٌ ماضٍ لا يُلمس ولو حُرّف المعرّف. ولا يُغيَّر status: التأكيد إشارة «سأأتي»
 * للطاقم، والوصول الفعلي يبقى بقرار الاستقبال.
 */
export async function portalConfirmAttendance(
  appointmentId: number,
  patientId: number,
  today: string,
): Promise<{ ok: true; confirmedAt: string } | { ok: false; reason: "not_found" | "not_booked" | "past" | "too_far" }> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; status: string; scheduled_date: Date; patient_confirmed_at: Date | null;
  }>(
    `SELECT id, status, scheduled_date, patient_confirmed_at FROM appointments
      WHERE id = $1 AND patient_id = $2`,
    [appointmentId, patientId],
  );
  const row = rows[0];
  if (!row) return { ok: false, reason: "not_found" };
  const date = row.scheduled_date;
  const scheduledDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const verdict = confirmVerdict({ status: row.status, scheduledDate }, today);
  if (!verdict.ok) return { ok: false, reason: verdict.reason };

  if (row.patient_confirmed_at) {
    return { ok: true, confirmedAt: row.patient_confirmed_at.toISOString() };
  }
  const updated = await getPool().query<{ confirmed: Date }>(
    `UPDATE appointments SET patient_confirmed_at = NOW()
      WHERE id = $1 AND patient_id = $2 AND status = 'booked' AND patient_confirmed_at IS NULL
      RETURNING patient_confirmed_at AS confirmed`,
    [appointmentId, patientId],
  );
  if (!updated.rows[0]) return { ok: false, reason: "not_found" };
  return { ok: true, confirmedAt: updated.rows[0].confirmed.toISOString() };
}

/**
 * كشف حساب المريض في البوابة — مصدر الحقيقة نفسه.
 *
 * هذه الدالة لا تُحسِب ولا تُجمع: تستدعي `patientLedger()` حصرًا، وهي نفسها التي
 * تخدم شاشة الحساب الداخلية والكشف المطبوع. معيار القبول الثاني للمرحلة هنا بالبناء.
 */
export async function portalStatement(patientId: number) {
  return patientLedger(patientId);
}

/** إرسال استمارة صحية — نسخة جديدة تُضاف إلى سجل الصحة. */
export async function createIntakeForm(
  patientId: number,
  answers: IntakeAnswers,
  /** (P1 intake) موظفٌ دوّن ما قاله المريض — نسخةٌ جديدة باسمه، لا تعديلٌ لسابقتها. */
  recordedBy?: { actor: string; actorRole: string },
): Promise<{ id: number; createdAt: string }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number; created_at: Date }>(
    `INSERT INTO patient_intake_forms (patient_id, answers) VALUES ($1, $2::jsonb)
      RETURNING id, created_at`,
    [patientId, JSON.stringify(answers)],
  );
  await recordAudit(recordedBy
    ? {
        action: "intake.staff",
        entity: "patient",
        entityId: patientId,
        details: { الاستمارة: rows[0].id, الحالات: answers.conditions.length, ملاحظة: Boolean(answers.note) },
        actor: recordedBy.actor,
        actorRole: recordedBy.actorRole,
      }
    : {
        action: "portal.intake",
        entity: "patient",
        entityId: patientId,
        details: { conditions: answers.conditions.length, hasNote: Boolean(answers.note) },
        actor: "بوابة المريض",
      });
  return { id: rows[0].id, createdAt: rows[0].created_at.toISOString() };
}

/** (P1 intake) نسخة استمارة صحية في سجلها — كما حُفظت، مع من دوّنها إن كان موظفًا. */
export interface IntakeFormEntry {
  id: number;
  createdAt: string;
  answers: IntakeAnswers;
  /** اسم الموظف الذي دوّنها، أو null إن أرسلها المريض بنفسه (البوابة/الاستقبال الذاتي). */
  recordedBy: string | null;
}

/** يقرأ JSONB الاستمارة بأمان — نسخةٌ قديمة ناقصة الحقول لا تكسر العرض. */
function normalizeIntakeAnswers(raw: unknown): IntakeAnswers {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
  return {
    conditions: Array.isArray(source.conditions)
      ? source.conditions.filter((value): value is string => typeof value === "string")
      : [],
    allergies: text(source.allergies),
    medications: text(source.medications),
    emergencyName: text(source.emergencyName),
    emergencyPhone: text(source.emergencyPhone),
    note: text(source.note),
  };
}

/**
 * (P1 intake) سجلّ الاستمارات الصحية للمريض — الأحدث أولًا، قراءةٌ فقط.
 * السجل إضافيٌّ بطبيعته: كل إرسالٍ صفٌّ جديد، ولا مسار يعدّل صفًّا سابقًا.
 */
export async function listIntakeForms(patientId: number, limit = 50): Promise<IntakeFormEntry[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number; created_at: Date; answers: unknown; recorded_by: string | null }>(
    `SELECT f.id, f.created_at, f.answers,
            (SELECT l.actor FROM audit_log l
              WHERE l.action = 'intake.staff' AND l.entity = 'patient' AND l.entity_id = f.patient_id::text
                AND l.details->>'الاستمارة' = f.id::text
              ORDER BY l.id LIMIT 1) AS recorded_by
       FROM patient_intake_forms f
      WHERE f.patient_id = $1
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT $2`,
    [patientId, Math.max(1, Math.min(200, Math.round(limit)))],
  );
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at.toISOString(),
    answers: normalizeIntakeAnswers(row.answers),
    recordedBy: row.recorded_by,
  }));
}

/** آخر استمارة صحية للمريض — تُقرأ فيها الحالة الحالية. */
export async function latestIntakeForm(
  patientId: number,
): Promise<{ id: number; createdAt: string; answers: IntakeAnswers } | null> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number; created_at: Date; answers: IntakeAnswers }>(
    `SELECT id, created_at, answers FROM patient_intake_forms
      WHERE patient_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [patientId],
  );
  const row = rows[0];
  return row
    ? { id: row.id, createdAt: row.created_at.toISOString(), answers: row.answers }
    : null;
}

