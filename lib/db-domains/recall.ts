import { FOLLOW_UP_LOOKBACK_DAYS, daysBetween, type OpenPastAppointment, type RecallRow } from "../recall";
import { ensureSchema, getPool, CLINIC_TIME_ZONE, dateText, getSettings, type TransitionActor, transitionAppointment } from "../db";

// ─── الاستدعاء ومتابعة المتغيّبين ────────────────────────────────────────────


/**
 * المتغيّبون الذين لم يُتابَعوا بعد.
 *
 * موعد فائت بلا مكالمة هو المريض الذي يفهم أن العيادة لم تلاحظ غيابه. والمدى محدود
 * بشهر: الاتصال بمن تغيّب قبل ثلاثة أشهر ليس متابعة غياب — إنه استدعاء، وله قائمته.
 */
export async function listMissedAppointments(): Promise<RecallRow[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; patient_id: number; full_name: string; phone: string | null;
    scheduled_date: Date; note: string | null;
  }>(
    `SELECT a.id, a.patient_id, p.full_name, p.phone, a.scheduled_date, a.note
       FROM appointments a JOIN patients p ON p.id = a.patient_id
      WHERE a.status = 'no_show'
        AND a.follow_up_at IS NULL
        AND a.scheduled_date > (NOW() AT TIME ZONE $1)::date - ($2::int * INTERVAL '1 day')
      ORDER BY a.scheduled_date ASC
      LIMIT 100`,
    [CLINIC_TIME_ZONE, await followUpLookbackDays()],
  );
  return rows.map((row) => ({
    kind: "missed" as const,
    id: row.id,
    patientId: row.patient_id,
    patientName: row.full_name,
    patientPhone: row.phone,
    referenceDate: dateText(row.scheduled_date),
    note: row.note,
  }));
}

/**
 * مدى متابعة المواعيد — من الإعداد، وبالافتراضيّ عند غيابه أو فساده.
 *
 * تقرؤه القائمتان معًا (المعلّقة والمتغيّبون) من هذه الدالّة الواحدة، فيستحيل أن
 * يختلف حدّاهما ويضيع مريضٌ بينهما — وهي العلّة التي أثبتتها رحلة المواعيد.
 */
async function followUpLookbackDays(): Promise<number> {
  const settings = await getSettings();
  const value = Number(settings["ops.follow_up_lookback_days"]);
  return Number.isInteger(value) && value > 0 ? value : FOLLOW_UP_LOOKBACK_DAYS;
}

/**
 * المواعيد التي مضت ولم تُغلَق.
 *
 * **الثقب الذي تسدّه هذه الدالة**: الموعد المحجوز الذي مضى تاريخه لم يكن يظهر في
 * أي شاشة. ليس في قائمة اليوم — تاريخه مضى. وليس في قائمة المتغيّبين — تلك تشترط
 * الحالة `no_show`، ولا أحد يضعها لأن أحدًا لم يكن يرى الموعد أصلًا. فكان يبقى
 * `booked` إلى الأبد: المريض لم يحضر ولم يتصل به أحد، والعيادة لا تعلم أنه غاب.
 *
 * والمدى من ثابت المتابعة المشترك: أقدمُ من ذلك ليس متابعةَ غياب بل استدعاءً، وله
 * قائمته. واليوم بتوقيت العيادة لا بتوقيت الخادم — خادمٌ على UTC يعدّ موعدَ أمسِ
 * العيادة «اليوم» ثلاثَ ساعاتٍ بعد منتصف الليل.
 */
export async function listOpenPastAppointments(): Promise<OpenPastAppointment[]> {
  await ensureSchema();
  const { rows } = await getPool().query<{
    id: number; patient_id: number; full_name: string; phone: string | null;
    scheduled_date: Date; scheduled_time: string; note: string | null;
    doctor_name: string | null; today: string;
  }>(
    `SELECT a.id, a.patient_id, p.full_name, p.phone, a.scheduled_date, a.scheduled_time,
            a.note, doc.name AS doctor_name,
            (NOW() AT TIME ZONE $1)::date::text AS today
       FROM appointments a
       JOIN patients p ON p.id = a.patient_id
       LEFT JOIN parties doc ON doc.id = a.doctor_id
      WHERE a.status = 'booked'
        AND a.scheduled_date < (NOW() AT TIME ZONE $1)::date
        /* أكبر-من لا أكبر-أو-يساوي: نفسُ حدّ قائمة المتغيّبين بالضبط. لو شمل
           هذا اليومَ الثلاثين وذاك استثناه، لصار موعدٌ عمره ثلاثون يومًا يظهر
           هنا، وحين يُقال «لم يحضر» يخرج من هنا ولا يدخل هناك — فيختفي المريض. */
        AND a.scheduled_date > (NOW() AT TIME ZONE $1)::date - ($2::int * INTERVAL '1 day')
      ORDER BY a.scheduled_date ASC, a.scheduled_time ASC
      LIMIT 200`,
    [CLINIC_TIME_ZONE, await followUpLookbackDays()],
  );
  return rows.map((row) => {
    const date = row.scheduled_date;
    const scheduledDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return {
      id: row.id,
      patientId: row.patient_id,
      patientName: row.full_name,
      patientPhone: row.phone,
      scheduledDate,
      scheduledTime: String(row.scheduled_time).slice(0, 5),
      doctorName: row.doctor_name,
      note: row.note,
      daysLate: daysBetween(scheduledDate, row.today),
    };
  });
}

/**
 * يُغلق موعدًا مضى: «تمّت» أو «لم يحضر».
 * فحص التاريخ والحالة تحت قفل الموعد في معاملة الانتقال نفسها، فلا يتجاوز
 * نقلٌ متزامن إلى المستقبل هذا الحارس، ولا يكتب الغياب فوق وصول مسجّل.
 */
export async function resolvePastBooking(
  id: number,
  outcome: "done" | "no_show",
  who: TransitionActor = { actor: "الاستقبال" },
): Promise<boolean> {
  const result = await transitionAppointment(id, outcome, {
    ...who,
    reason: who.reason ?? null,
  }, { pastBookingOnly: true });
  return result.ok;
}

/**
 * يُغلق موعدًا محجوزًا بإلغاءٍ أو غياب — والحارس في الجملة.
 *
 * الشاشة لا تعرض الزرّين إلا على المحجوز، والخادم كان يكتب الحالة على أي صفٍّ
 * مهما كانت حالته: جهازان يضغطان معًا — أحدهما «وصل» والآخر «لم يحضر» — كان
 * أحدهما يمحو الآخر بلا أثر. الآن يُردّ الثاني بتعارضٍ صريح.
 */
export async function closeBookedAppointment(
  id: number,
  status: "cancelled" | "no_show",
  who: TransitionActor = { actor: "الاستقبال" },
): Promise<boolean> {
  /* يمرّ من الطريق المحروس نفسه: الحارس كان هنا أصلًا، والجديد أنّ الانتقال صار
     يترك سطرًا في السجلّ. سجلٌّ فيه ثقوبٌ للمسارات الأكثر استعمالًا لا يُسأل. */
  const result = await transitionAppointment(id, status, {
    ...who,
    reason: who.reason ?? (status === "cancelled" ? "أُلغي من شاشة اليوم" : null),
  });
  return result.ok;
}

/**
 * المنقطعون: مرضى مضى على آخر نشاط لهم أكثر من المدة، ولا موعد قادم لهم.
 *
 * شرط «لا موعد قادم» هو الذي يجعل القائمة صالحة: من انقطع شهرين ولكنه حاجز الأسبوع
 * القادم ليس منقطعًا، والاتصال به يقول له إن العيادة لا تعرف مواعيدها.
 *
 * «آخر نشاط» أكبر التاريخين — آخر زيارة وآخر موعد — لأن المريض قد يكون له موعد
 * مسجّل بلا زيارة (سُجّل يدويًا) أو زيارة بلا موعد (مريض مشي).
 *
 * ومن استُدعي في آخر ثلاثين يومًا يخرج مؤقتًا: مكالمتان في أسبوع إلحاحٌ لا اهتمام.
 */
export async function listLapsedPatients(weeks: number): Promise<RecallRow[]> {
  await ensureSchema();
  const days = Math.max(1, Math.round(weeks * 7));
  const { rows } = await getPool().query<{
    id: number; full_name: string; phone: string | null; last_activity: Date; note: string | null;
  }>(
    `WITH activity AS (
       SELECT p.id, p.full_name, p.phone, p.note, p.recalled_at,
              GREATEST(
                COALESCE((SELECT MAX(v.arrived_at)::date FROM visits v WHERE v.patient_id = p.id), p.created_at::date),
                COALESCE((SELECT MAX(a.scheduled_date) FROM appointments a
                           WHERE a.patient_id = p.id AND a.status IN ('done', 'arrived')), p.created_at::date)
              ) AS last_activity
         FROM patients p
        WHERE NOT EXISTS (
                SELECT 1 FROM appointments f
                 WHERE f.patient_id = p.id
                   AND f.scheduled_date >= CURRENT_DATE
                   AND f.status IN ('booked', 'arrived')
              )
     )
     SELECT id, full_name, phone, note, last_activity
       FROM activity
      WHERE last_activity < CURRENT_DATE - ($1::int * INTERVAL '1 day')
        AND (recalled_at IS NULL OR recalled_at < NOW() - INTERVAL '30 days')
      ORDER BY last_activity ASC
      LIMIT 100`,
    [days],
  );
  return rows.map((row) => ({
    kind: "lapsed" as const,
    id: row.id,
    patientId: row.id,
    patientName: row.full_name,
    patientPhone: row.phone,
    referenceDate: dateText(row.last_activity),
    note: row.note,
  }));
}

/**
 * يُسجَّل بعد فتح واتساب لا قبله: التسجيل قبل الفتح يزعم متابعةً لم تحدث.
 *
 * `COALESCE` يُبقي أول وقت متابعة: ضغطة ثانية على الزر — أو فتح واتساب مرتين —
 * كانت ستكتب وقتًا جديدًا فيبدو أننا تابعنا المتغيّب اليوم وقد تابعناه قبل أسبوع.
 * التاريخ الأول هو الحقيقة، وهو ما يُقاس به أثر المتابعة.
 */
export async function markAppointmentFollowedUp(id: number): Promise<boolean> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE appointments SET follow_up_at = COALESCE(follow_up_at, NOW())
      WHERE id = $1 AND status = 'no_show'`,
    [id],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * آخر استدعاء — لا أوّله: عليه يقوم إخفاء المريض ثلاثين يومًا عن القائمة. لو حُفظ
 * الأول لعاد المريض إلى القائمة كل يوم بعد شهر من أول اتصال مهما اتُّصل به بعده.
 */
export async function markPatientRecalled(id: number): Promise<boolean> {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `UPDATE patients SET recalled_at = NOW() WHERE id = $1`, [id],
  );
  return (rowCount ?? 0) > 0;
}

