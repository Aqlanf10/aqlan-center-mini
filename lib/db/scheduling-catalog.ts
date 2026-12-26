import { OPEN_STATUSES, describeWindow, validateWaitingEntry, type ContactChannel, type ContactEvent, type ContactOutcome, type PreferredShift, type WaitingEntry, type WaitingEntryInput, type Weekday } from "../waiting-list";
import { STARTER_SERVICES, normalizeCode, validateService, type AppointmentService, type AppointmentServiceInput } from "../appointment-services";
import { ensureSchema, getPool, type DbClient, recordAudit, CLINIC_TIME_ZONE } from "../db";

/* ═══ (المرحلة ٤ب) خدمات المواعيد — كتالوجٌ يملكه المالك ═══════════════════ */

interface AppointmentServiceRow {
  id: number; code: string; name_ar: string; name_en: string | null; specialty: string;
  default_duration_minutes: number; buffer_before_minutes: number; buffer_after_minutes: number;
  requires_provider: boolean; requires_chair: boolean;
  allows_concurrent_provider_work: boolean; consumes_emergency_reserve: boolean;
  priority: number; badge_class: string | null; is_active: boolean; sort_order: number;
  legacy_type: string | null;
  created_at: Date; created_by: string | null; updated_at: Date; updated_by: string | null;
}

const SERVICE_SELECT = `
  SELECT id, code, name_ar, name_en, specialty, default_duration_minutes,
         buffer_before_minutes, buffer_after_minutes, requires_provider, requires_chair,
         allows_concurrent_provider_work, consumes_emergency_reserve, priority,
         badge_class, is_active, sort_order, legacy_type,
         created_at, created_by, updated_at, updated_by
    FROM appointment_services`;

function toAppointmentService(row: AppointmentServiceRow): AppointmentService {
  return {
    id: row.id, code: row.code, nameAr: row.name_ar, nameEn: row.name_en,
    specialty: row.specialty as AppointmentService["specialty"],
    defaultDurationMinutes: row.default_duration_minutes,
    bufferBeforeMinutes: row.buffer_before_minutes,
    bufferAfterMinutes: row.buffer_after_minutes,
    requiresProvider: row.requires_provider, requiresChair: row.requires_chair,
    allowsConcurrentProviderWork: row.allows_concurrent_provider_work,
    consumesEmergencyReserve: row.consumes_emergency_reserve,
    priority: row.priority, badgeClass: row.badge_class,
    isActive: row.is_active, sortOrder: row.sort_order, legacyType: row.legacy_type,
    createdAt: row.created_at.toISOString(), createdBy: row.created_by,
    updatedAt: row.updated_at.toISOString(), updatedBy: row.updated_by,
  };
}

/**
 * يزرع الكتالوج الابتدائي مرّةً واحدة.
 *
 * `ON CONFLICT DO NOTHING` على الرمز: تشغيلٌ ثانٍ لا يعيد كتابة ما عدّله المالك.
 * بذرةٌ تُعاد كل إقلاع تمحو قراره — وهي أسوأ من ألّا تكون.
 */
export async function seedAppointmentServices(): Promise<number> {
  await ensureSchema();
  return await seedAppointmentServicesOnPool();
}

/**
 * البذر بلا `ensureSchema` — لتُستدعى من داخله.
 *
 * الكتالوج كان يُنشأ جدولًا فارغًا ولا يُبذَر في أي مسار إنتاجيّ: `seedAppointmentServices`
 * لم يكن لها مستدعٍ غير اختبار. فكلُّ قاعدةٍ جديدة تُقلع بكتالوجٍ فارغ — الشاشة بلا
 * خدمات، والأنواع القديمة لا تجد ما تُحسم إليه. وهي تُستدعى من `ensureSchema` الآن،
 * ولا يصحّ أن تناديه من داخله فتنتظر وعدًا لم يُحسم بعد.
 */
export async function seedAppointmentServicesOnPool(): Promise<number> {
  let inserted = 0;
  for (const service of STARTER_SERVICES) {
    const { rowCount } = await getPool().query(
      `INSERT INTO appointment_services
         (code, name_ar, specialty, default_duration_minutes, buffer_before_minutes,
          buffer_after_minutes, requires_provider, requires_chair,
          allows_concurrent_provider_work, consumes_emergency_reserve, priority,
          badge_class, is_active, sort_order, legacy_type, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'النظام','النظام')
       ON CONFLICT (code) DO NOTHING`,
      [
        service.code, service.nameAr, service.specialty, service.defaultDurationMinutes,
        service.bufferBeforeMinutes, service.bufferAfterMinutes, service.requiresProvider,
        service.requiresChair, service.allowsConcurrentProviderWork,
        service.consumesEmergencyReserve, service.priority, service.badgeClass ?? null,
        service.isActive, service.sortOrder, service.legacyType ?? null,
      ],
    );
    inserted += rowCount ?? 0;
  }
  return inserted;
}

export async function listAppointmentServices(
  options: { includeInactive?: boolean } = {},
): Promise<AppointmentService[]> {
  await ensureSchema();
  const { rows } = await getPool().query<AppointmentServiceRow>(
    `${SERVICE_SELECT}
      ${options.includeInactive ? "" : "WHERE is_active = TRUE"}
      ORDER BY sort_order, id`,
  );
  return rows.map(toAppointmentService);
}

export async function getAppointmentService(id: number): Promise<AppointmentService | null> {
  await ensureSchema();
  const { rows } = await getPool().query<AppointmentServiceRow>(`${SERVICE_SELECT} WHERE id = $1`, [id]);
  return rows[0] ? toAppointmentService(rows[0]) : null;
}

/** Read current scheduling identity on the existing booking transaction.
 * Call only after its day lock. SHARE blocks ordinary non-key catalogue edits
 * and deletion until commit/rollback, while allowing concurrent service readers.
 * No schema initialization or second pool connection inside the transaction. */
export async function lockAppointmentServiceForBooking(client: DbClient, id: number): Promise<AppointmentService | null> {
  const { rows } = await client.query<AppointmentServiceRow>(
    `${SERVICE_SELECT} WHERE id = $1 FOR SHARE`, [id],
  );
  return rows[0] ? toAppointmentService(rows[0]) : null;
}

/**
 * يحسم الخدمة من موعدٍ قديم بالرمز النصّيّ المخزَّن.
 *
 * مواعيدُ ما قبل هذه المرحلة تحمل `appointment_type` نصًّا (`consultation`…)، وهي
 * تبقى كما هي — لا تُعاد كتابتها. والجسر `legacy_type` يجعلها تُقرأ باسمها الصحيح
 * وتُحسب بمدّتها الصحيحة.
 */
export async function resolveServiceByLegacyType(type: string): Promise<AppointmentService | null> {
  await ensureSchema();
  const { rows } = await getPool().query<AppointmentServiceRow>(
    `${SERVICE_SELECT} WHERE legacy_type = $1 OR code = $1 ORDER BY is_active DESC, id LIMIT 1`,
    [type],
  );
  return rows[0] ? toAppointmentService(rows[0]) : null;
}

export type ServiceWriteResult =
  | { ok: true; service: AppointmentService }
  | { ok: false; message: string };

/** إنشاء خدمة — الرمز فريدٌ، والتصادم يُردّ برسالةٍ تقول أيّ رمزٍ تكرّر. */
export async function createAppointmentService(
  input: AppointmentServiceInput, actor: { actor: string; actorRole?: string | null },
): Promise<ServiceWriteResult> {
  await ensureSchema();
  const problem = validateService(input);
  if (problem) return { ok: false, message: problem };
  const code = normalizeCode(input.code);
  try {
    const { rows } = await getPool().query<AppointmentServiceRow>(
      `INSERT INTO appointment_services
         (code, name_ar, name_en, specialty, default_duration_minutes, buffer_before_minutes,
          buffer_after_minutes, requires_provider, requires_chair,
          allows_concurrent_provider_work, consumes_emergency_reserve, priority,
          badge_class, is_active, sort_order, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
       RETURNING id, code, name_ar, name_en, specialty, default_duration_minutes,
                 buffer_before_minutes, buffer_after_minutes, requires_provider, requires_chair,
                 allows_concurrent_provider_work, consumes_emergency_reserve, priority,
                 badge_class, is_active, sort_order, legacy_type,
                 created_at, created_by, updated_at, updated_by`,
      [
        code, input.nameAr.trim(), input.nameEn?.trim() || null, input.specialty,
        input.defaultDurationMinutes, input.bufferBeforeMinutes, input.bufferAfterMinutes,
        input.requiresProvider, input.requiresChair, input.allowsConcurrentProviderWork,
        input.consumesEmergencyReserve, input.priority, input.badgeClass ?? null,
        input.isActive, input.sortOrder, actor.actor,
      ],
    );
    const service = toAppointmentService(rows[0]);
    await recordAudit({
      action: "appointment_service.create", entity: "appointment_service",
      entityId: String(service.id), actor: actor.actor, actorRole: actor.actorRole ?? null,
      details: { الرمز: service.code, الاسم: service.nameAr, المدة: `${service.defaultDurationMinutes} دقيقة` },
    }).catch(() => {});
    return { ok: true, service };
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return { ok: false, message: `الرمز «${code}» مستعملٌ في خدمةٍ أخرى.` };
    }
    throw error;
  }
}

/**
 * تعديل خدمة — والرمز لا يُغيَّر.
 *
 * الرمز هوية: قواعدُ وتكاملاتٌ ومواعيدُ تاريخية تشير إليه. وتغييرُه صامتًا يكسر
 * ما بُني عليه. فالمالك يُعطّل خدمةً وينشئ غيرها إن أراد رمزًا آخر.
 */
export async function updateAppointmentService(
  id: number, input: AppointmentServiceInput, actor: { actor: string; actorRole?: string | null },
): Promise<ServiceWriteResult> {
  await ensureSchema();
  const before = await getAppointmentService(id);
  if (!before) return { ok: false, message: "الخدمة غير موجودة." };
  const problem = validateService({ ...input, code: before.code });
  if (problem) return { ok: false, message: problem };

  const { rows } = await getPool().query<AppointmentServiceRow>(
    `UPDATE appointment_services
        SET name_ar = $2, name_en = $3, specialty = $4, default_duration_minutes = $5,
            buffer_before_minutes = $6, buffer_after_minutes = $7, requires_provider = $8,
            requires_chair = $9, allows_concurrent_provider_work = $10,
            consumes_emergency_reserve = $11, priority = $12, badge_class = $13,
            is_active = $14, sort_order = $15, updated_at = NOW(), updated_by = $16
      WHERE id = $1
      RETURNING id, code, name_ar, name_en, specialty, default_duration_minutes,
                buffer_before_minutes, buffer_after_minutes, requires_provider, requires_chair,
                allows_concurrent_provider_work, consumes_emergency_reserve, priority,
                badge_class, is_active, sort_order, legacy_type,
                created_at, created_by, updated_at, updated_by`,
    [
      id, input.nameAr.trim(), input.nameEn?.trim() || null, input.specialty,
      input.defaultDurationMinutes, input.bufferBeforeMinutes, input.bufferAfterMinutes,
      input.requiresProvider, input.requiresChair, input.allowsConcurrentProviderWork,
      input.consumesEmergencyReserve, input.priority, input.badgeClass ?? null,
      input.isActive, input.sortOrder, actor.actor,
    ],
  );
  const service = toAppointmentService(rows[0]);

  /* السجلّ يحمل ما تغيّر فعلًا لا الحقول كلّها: صفٌّ يقول «تغيّر كل شيء» لا يُقرأ. */
  const changes: Record<string, string> = {};
  const compare = <K extends keyof AppointmentService>(key: K, label: string) => {
    if (String(before[key]) !== String(service[key])) {
      changes[label] = `${String(before[key])} ← ${String(service[key])}`;
    }
  };
  compare("nameAr", "الاسم");
  compare("specialty", "التخصص");
  compare("defaultDurationMinutes", "المدة");
  compare("bufferBeforeMinutes", "تجهيز قبل");
  compare("bufferAfterMinutes", "تجهيز بعد");
  compare("requiresProvider", "يحتاج طبيبًا");
  compare("requiresChair", "يحتاج كرسيًّا");
  compare("allowsConcurrentProviderWork", "يسمح بالتوازي");
  compare("consumesEmergencyReserve", "يستهلك احتياطي الطوارئ");
  compare("priority", "الأولوية");
  compare("isActive", "نشط");
  compare("sortOrder", "الترتيب");

  if (Object.keys(changes).length > 0) {
    await recordAudit({
      action: before.isActive !== service.isActive
        ? (service.isActive ? "appointment_service.activate" : "appointment_service.deactivate")
        : "appointment_service.update",
      entity: "appointment_service", entityId: String(id),
      actor: actor.actor, actorRole: actor.actorRole ?? null,
      details: { الرمز: service.code, ...changes },
    }).catch(() => {});
  }
  return { ok: true, service };
}

/* ═══ حجب الأطباء ═══════════════════════════════════════════════════════════ */

export interface ProviderBlock {
  id: string;
  providerId: number;
  startsAt: string;
  endsAt: string;
  reason: string;
  cancelledAt: string | null;
  createdBy: string;
  createdAt: string;
}

export async function listProviderBlocks(
  providerId: number, date: string, client?: DbClient,
): Promise<ProviderBlock[]> {
  /* على اتصال المعاملة حين يُمرَّر: قراءةُ الحجب أثناء قفل اليوم يجب ألّا تطلب
     اتصالًا ثانيًا من المسبح — وإلا تعلّقت المعاملات المتنافسة كلُّها تنتظر
     اتصالًا يحجزه بعضُها بعضًا. */
  if (!client) await ensureSchema();
  const runner: Pick<DbClient, "query"> = client ?? getPool();
  // Match clinic-day-sql: broad indexed bounds, then exact local dates. Midnight
  // can repeat (e.g. Havana), so AT TIME ZONE alone may miss its first occurrence.
  // Each date boundary is converted independently; a clinic day need not be 24h.
  // PostgreSQL timestamps have microsecond precision: the last included instant
  // of [starts_at, ends_at) keeps a block ending at midnight out of the next day.
  const { rows } = await runner.query<{
    id: string; provider_id: number; starts_at: Date; ends_at: Date; reason: string;
    cancelled_at: Date | null; created_by: string; created_at: Date;
  }>(
    `SELECT id::text, provider_id, starts_at, ends_at, reason, cancelled_at, created_by, created_at
       FROM provider_blocks
      WHERE provider_id = $1 AND cancelled_at IS NULL
        AND starts_at < (($2::date + 1)::timestamp AT TIME ZONE $3) + INTERVAL '1 day'
        AND ends_at > ($2::date::timestamp AT TIME ZONE $3) - INTERVAL '1 day'
        AND (starts_at AT TIME ZONE $3)::date <= $2::date
        AND ((ends_at - INTERVAL '1 microsecond') AT TIME ZONE $3)::date >= $2::date
      ORDER BY starts_at`,
    [providerId, date, CLINIC_TIME_ZONE],
  );
  return rows.map((row) => ({
    id: row.id, providerId: row.provider_id,
    startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
    reason: row.reason, cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    createdBy: row.created_by, createdAt: row.created_at.toISOString(),
  }));
}

/**
 * إلغاء الحجب — طيٌّ لا حذف.
 *
 * الحجب سببٌ مُنع به مرضى من مواعيد. ومحوُه من الوجود يجعل جدول ذلك اليوم غير
 * مفهومٍ بعد شهر: لماذا كان فارغًا؟ فيُطوى بختمٍ ومن طواه، ويبقى مقروءًا.
 */
export async function cancelProviderBlock(
  id: string, actor: { actor: string; actorRole?: string | null },
): Promise<{ ok: boolean; reason?: "not_found" | "already_cancelled" }> {
  await ensureSchema();
  /* الحارس داخل الجملة لا في فحصٍ قبلها: ضغطتان معًا على «إلغاء» — واحدةٌ تنجح
     والأخرى تعرف أنها لم تفعل شيئًا، بدل أن تكتبا ختمين ويضيع الأول. */
  const { rows } = await getPool().query<{ id: string }>(
    `UPDATE provider_blocks
        SET cancelled_at = NOW(), cancelled_by = $2
      WHERE id = $1::bigint AND cancelled_at IS NULL
      RETURNING id::text`,
    [id, actor.actor],
  );
  if (rows.length === 0) {
    const { rows: existing } = await getPool().query<{ id: string }>(
      `SELECT id::text FROM provider_blocks WHERE id = $1::bigint`, [id],
    );
    return { ok: false, reason: existing.length ? "already_cancelled" : "not_found" };
  }
  await recordAudit({
    action: "provider_block.cancel", entity: "provider_block", entityId: id,
    actor: actor.actor, actorRole: actor.actorRole ?? null, details: {},
  }).catch(() => {});
  return { ok: true };
}

export async function createProviderBlock(input: {
  providerId: number; startsAt: string; endsAt: string; reason: string;
  actor: string; actorRole?: string | null;
}): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  await ensureSchema();
  if (!(input.reason ?? "").trim()) return { ok: false, message: "اكتب سبب الحجب." };
  if (new Date(input.endsAt).getTime() <= new Date(input.startsAt).getTime()) {
    return { ok: false, message: "نهاية الحجب يجب أن تكون بعد بدايته." };
  }
  const { rows } = await getPool().query<{ id: string }>(
    `INSERT INTO provider_blocks (provider_id, starts_at, ends_at, reason, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id::text`,
    [input.providerId, input.startsAt, input.endsAt, input.reason.trim().slice(0, 300), input.actor],
  );
  await recordAudit({
    action: "provider_block.create", entity: "provider_block", entityId: rows[0].id,
    actor: input.actor, actorRole: input.actorRole ?? null,
    details: { الطبيب: String(input.providerId), من: input.startsAt, إلى: input.endsAt, السبب: input.reason },
  }).catch(() => {});
  return { ok: true, id: rows[0].id };
}

/* ═══ (المرحلة ٥) قائمة الانتظار ══════════════════════════════════════════ */

interface WaitingRow {
  id: number; patient_id: number; service_id: number | null; doctor_id: number | null;
  earliest_date: string | null; latest_date: string | null; preferred_period: string;
  preferred_days: number[] | null; same_day_available: boolean | null;
  preferred_shift: string | null; booking_claim_at: Date | null;
  contact_attempts?: number; last_outcome?: string | null; last_contact_at?: Date | null;
  urgency: string; duration_minutes: number | null; note: string | null; status: string;
  offered_at: Date | null; offered_by: string | null; appointment_id: number | null;
  resolved_at: Date | null; resolved_by: string | null; resolution_reason: string | null;
  created_at: Date; created_by: string | null;
  patient_name?: string; patient_phone?: string | null;
  service_name?: string | null; doctor_name?: string | null;
}

const WAITING_SELECT = `
  SELECT w.id, w.patient_id, w.service_id, w.doctor_id,
         w.earliest_date::text, w.latest_date::text, w.preferred_period, w.urgency,
         w.preferred_days, w.same_day_available, w.preferred_shift, w.booking_claim_at,
         (SELECT COUNT(*)::int FROM waiting_list_contact_events e
           WHERE e.waiting_list_id = w.id) AS contact_attempts,
         (SELECT e.outcome FROM waiting_list_contact_events e
           WHERE e.waiting_list_id = w.id
           ORDER BY e.contacted_at DESC, e.id DESC LIMIT 1) AS last_outcome,
         (SELECT e.contacted_at FROM waiting_list_contact_events e
           WHERE e.waiting_list_id = w.id
           ORDER BY e.contacted_at DESC, e.id DESC LIMIT 1) AS last_contact_at,
         w.duration_minutes, w.note, w.status,
         w.offered_at, w.offered_by, w.appointment_id,
         w.resolved_at, w.resolved_by, w.resolution_reason,
         w.created_at, w.created_by,
         p.full_name AS patient_name, p.phone AS patient_phone,
         s.name_ar   AS service_name, doc.name AS doctor_name
    FROM waiting_list w
    JOIN patients p ON p.id = w.patient_id
    LEFT JOIN appointment_services s ON s.id = w.service_id
    LEFT JOIN parties doc ON doc.id = w.doctor_id`;

function toWaitingEntry(row: WaitingRow): WaitingEntry {
  return {
    id: row.id,
    patientId: row.patient_id,
    serviceId: row.service_id,
    doctorId: row.doctor_id,
    earliestDate: row.earliest_date,
    latestDate: row.latest_date,
    preferredPeriod: row.preferred_period as WaitingEntry["preferredPeriod"],
    /* الغياب يعني صفًّا سابقًا للهجرة 0010 — وحينها: أيّ يوم، وأيّ وردية،
       ومتاحٌ اليوم (وهو ما كان عليه فعلًا قبل العمود). */
    preferredDays: (row.preferred_days ?? []).map(Number) as Weekday[],
    sameDayAvailable: row.same_day_available ?? true,
    preferredShift: (row.preferred_shift ?? "any") as PreferredShift,
    bookingClaimAt: row.booking_claim_at ? row.booking_claim_at.toISOString() : null,
    contactAttempts: row.contact_attempts ?? 0,
    lastOutcome: (row.last_outcome ?? null) as ContactOutcome | null,
    lastContactAt: row.last_contact_at ? row.last_contact_at.toISOString() : null,
    urgency: row.urgency as WaitingEntry["urgency"],
    durationMinutes: row.duration_minutes,
    note: row.note,
    status: row.status as WaitingEntry["status"],
    offeredAt: row.offered_at ? row.offered_at.toISOString() : null,
    offeredBy: row.offered_by,
    appointmentId: row.appointment_id,
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    resolvedBy: row.resolved_by,
    resolutionReason: row.resolution_reason,
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by,
    patientName: row.patient_name,
    patientPhone: row.patient_phone ?? null,
    serviceName: row.service_name ?? null,
    doctorName: row.doctor_name ?? null,
  };
}

/**
 * من ينتظر الآن.
 *
 * المفتوحة وحدها افتراضًا: القائمة أداةُ عملٍ يوميّة، وإغراقُها بمن حُجز له
 * منذ شهر يجعلها لا تُقرأ. والمُغلقة تُطلب صراحةً للمراجعة.
 */
export async function listWaitingEntries(
  options: { includeResolved?: boolean; patientId?: number } = {},
): Promise<WaitingEntry[]> {
  await ensureSchema();
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (!options.includeResolved) clauses.push(`w.status = ANY($${params.push(OPEN_STATUSES)}::text[])`);
  if (options.patientId) clauses.push(`w.patient_id = $${params.push(options.patientId)}`);
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const { rows } = await getPool().query<WaitingRow>(
    `${WAITING_SELECT}${where}
      ORDER BY CASE w.urgency WHEN 'urgent' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END,
               w.created_at, w.id`,
    params,
  );
  return rows.map(toWaitingEntry);
}

export async function getWaitingEntry(id: number): Promise<WaitingEntry | null> {
  await ensureSchema();
  const { rows } = await getPool().query<WaitingRow>(`${WAITING_SELECT} WHERE w.id = $1`, [id]);
  return rows[0] ? toWaitingEntry(rows[0]) : null;
}

export type WaitingWriteResult =
  | { ok: true; entry: WaitingEntry }
  | { ok: false; message: string };

/**
 * إضافةٌ إلى القائمة.
 *
 * ولا يُضاف المريض مرتين: من ينتظر بالفعل يُعاد إليه انتظاره القائم بدل أن
 * يُنشأ له صفٌّ ثانٍ — وإلا صار في القائمة اسمٌ مكرَّر يُنادى مرتين، ويُحتسب
 * في الطابور مرتين، ويُغلق أحدُهما فيبقى الآخر معلّقًا بلا سبب.
 */
export async function addWaitingEntry(
  input: WaitingEntryInput, actor: { actor: string; actorRole?: string | null },
): Promise<WaitingWriteResult> {
  await ensureSchema();
  const problem = validateWaitingEntry(input);
  if (problem) return { ok: false, message: problem };

  /* الحارس في القاعدة: فهرسٌ فريدٌ جزئيّ على المفتوحين. وفحصٌ يسبق الإدراج
     يمرّ منه اثنان معًا — وهو العطب نفسه الذي يمنعه `transitionAppointment`
     بوضع شرطه داخل جملة التحديث. فـ`ON CONFLICT DO NOTHING` يجعل القاعدة هي
     الحَكَم، والصفُّ الفارغ يعني أنّ غيرنا سبقنا. */
  /* و`ON CONFLICT` بلا استدلالٍ على فهرسٍ بعينه عمدًا: بعد الهجرة ٠٠١٠ صار
     الحارسان فهرسين جزئيّين — واحدٌ للمريض مع خدمة، وآخرُ لصفّه العامّ — ولا
     تستدلّ الجملةُ الواحدة عليهما معًا. وذكرُ أحدهما يجعل الآخر يرفع خطأً بدل
     أن يُردّ التكرار بلطف، فيرى الموظّف عطبًا مكان رسالةٍ عربية. */
  const { rows } = await getPool().query<{ id: number }>(
    `INSERT INTO waiting_list
       (patient_id, service_id, doctor_id, earliest_date, latest_date, preferred_period,
        urgency, duration_minutes, note, created_by,
        preferred_days, preferred_shift, same_day_available)
     VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11::smallint[],$12,$13)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [input.patientId, input.serviceId ?? null, input.doctorId ?? null,
     input.earliestDate || null, input.latestDate || null, input.preferredPeriod,
     input.urgency, input.durationMinutes ?? null,
     input.note ? input.note.slice(0, 300) : null, actor.actor,
     input.preferredDays ?? [], input.preferredShift ?? "any",
     input.sameDayAvailable === undefined ? true : input.sameDayAvailable !== false],
  );
  if (!rows[0]) {
    /* التصادم بالحاجة لا بالمريض: نفس المريض لنفس الخدمة، أو صفُّه العامّ. */
    const { rows: existing } = await getPool().query<{ id: number }>(
      `SELECT id FROM waiting_list
        WHERE patient_id = $1 AND status = ANY($2::text[])
          AND service_id IS NOT DISTINCT FROM $3 LIMIT 1`,
      [input.patientId, OPEN_STATUSES, input.serviceId ?? null],
    );
    return {
      ok: false,
      message: existing[0]
        ? `هذا المريض ينتظر هذه الحاجة سلفًا (رقم ${existing[0].id}).`
        : "هذا المريض ينتظر هذه الحاجة سلفًا.",
    };
  }
  const entry = await getWaitingEntry(rows[0].id);
  if (!entry) return { ok: false, message: "تعذّر حفظ الانتظار. أعد المحاولة." };
  await recordAudit({
    action: "waiting_list.add", entity: "waiting_list", entityId: String(entry.id),
    entityLabel: entry.patientName ?? `#${entry.id}`,
    actor: actor.actor, actorRole: actor.actorRole ?? null,
    details: {
      المريض: entry.patientName ?? String(entry.patientId),
      الإلحاح: entry.urgency,
      المدى: describeWindow(entry),
      الخدمة: entry.serviceName ?? "غير محدَّدة",
    },
  }).catch(() => {});
  return { ok: true, entry };
}

/**
 * تسجيلُ نداء — «اتّصلنا به».
 *
 * الحارس داخل جملة التحديث لا في فحصٍ قبلها: موظّفتان تفتحان القائمة وتضغطان
 * «نودي» على الاسم نفسه، فتفوز واحدة وتعرف الأخرى أنها لم تفعل شيئًا — بدل أن
 * تظنّا كلتاهما أنها نادت، فيُتّصل بالمريض مرتين أو لا يُتّصل به أصلًا.
 */
export async function markWaitingOffered(
  id: number, actor: { actor: string; actorRole?: string | null },
): Promise<{ ok: boolean; reason?: "not_found" | "not_open" }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number }>(
    `UPDATE waiting_list
        SET status = 'offered', offered_at = NOW(), offered_by = $2, updated_at = NOW()
      WHERE id = $1 AND status = 'waiting'
      RETURNING id`,
    [id, actor.actor],
  );
  if (rows.length === 0) {
    const current = await getWaitingEntry(id);
    return { ok: false, reason: current ? "not_open" : "not_found" };
  }
  await recordAudit({
    action: "waiting_list.offer", entity: "waiting_list", entityId: String(id),
    actor: actor.actor, actorRole: actor.actorRole ?? null, details: {},
  }).catch(() => {});
  return { ok: true };
}

/**
 * إغلاق الانتظار — حُجز، أو أُلغي، أو انتهى.
 *
 * ولا حذف: من انتظر شهرًا ثم اعتذر يبقى في السجلّ بسببه. وقائمةٌ تُحذف منها
 * الأسماء لا تُجيب «كم مريضًا ردَدْنا هذا الشهر؟» — وهو الرقم الذي يقول للمالك
 * إن كان يحتاج كرسيًّا ثالثًا.
 */
export async function resolveWaitingEntry(
  id: number,
  /* «حُجز» ليست من خيارات هذا الباب: الحالة لا تصير «حُجز» إلا في
     `markWaitingBooked` ومعها رقمُ موعدٍ وَلَده التحويل نفسه. وإبقاؤها هنا
     يترك بابًا ثانيًا لحالةٍ لها بابٌ واحد. */
  input: { status: "cancelled" | "expired"; reason?: string | null; appointmentId?: number | null },
  actor: { actor: string; actorRole?: string | null },
): Promise<{ ok: boolean; reason?: "not_found" | "already_resolved" }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number }>(
    `UPDATE waiting_list
        SET status = $2, resolved_at = NOW(), resolved_by = $3,
            resolution_reason = $4, appointment_id = COALESCE($5, appointment_id),
            updated_at = NOW()
      WHERE id = $1 AND status = ANY($6::text[])
      RETURNING id`,
    [id, input.status, actor.actor, input.reason ? input.reason.slice(0, 300) : null,
     input.appointmentId ?? null, OPEN_STATUSES],
  );
  if (rows.length === 0) {
    const current = await getWaitingEntry(id);
    return { ok: false, reason: current ? "already_resolved" : "not_found" };
  }
  await recordAudit({
    action: "waiting_list.resolve", entity: "waiting_list", entityId: String(id),
    actor: actor.actor, actorRole: actor.actorRole ?? null,
    details: { الحالة: input.status, السبب: input.reason ?? "", الموعد: input.appointmentId ?? "" },
  }).catch(() => {});
  return { ok: true };
}

/* ═══ (المرحلة ٥ — الإتمام) سجلّ الاتصال، وتعديل التفضيلات، والتحويل ══════ */

interface ContactEventRow {
  id: string; waiting_list_id: number; contacted_at: Date; contacted_by: string;
  contacted_by_role: string | null; channel: string; outcome: string;
  note: string | null; slot_date: string | null; slot_time: string | null;
  appointment_id: number | null;
}

const toContactEvent = (row: ContactEventRow): ContactEvent => ({
  id: row.id,
  waitingListId: row.waiting_list_id,
  contactedAt: row.contacted_at.toISOString(),
  contactedBy: row.contacted_by,
  contactedByRole: row.contacted_by_role,
  channel: row.channel as ContactChannel,
  outcome: row.outcome as ContactOutcome,
  note: row.note,
  slotDate: row.slot_date,
  slotTime: row.slot_time,
  appointmentId: row.appointment_id,
});

/** سجلُّ محاولات الاتصال بصفٍّ واحد — الأحدث أولًا. */
export async function listWaitingContactEvents(
  waitingListId: number,
): Promise<ContactEvent[]> {
  await ensureSchema();
  const { rows } = await getPool().query<ContactEventRow>(
    `SELECT id::text, waiting_list_id, contacted_at, contacted_by, contacted_by_role,
            channel, outcome, note, slot_date::text, slot_time::text, appointment_id
       FROM waiting_list_contact_events
      WHERE waiting_list_id = $1
      ORDER BY contacted_at DESC, id DESC`,
    [waitingListId],
  );
  return rows.map(toContactEvent);
}

/** سجلُّ الاتصال لعدّة صفوف دفعةً — لترشيحٍ يعرف من اتُّصل به دون استعلامٍ لكلٍّ. */
export async function listWaitingContactEventsFor(
  waitingListIds: readonly number[],
): Promise<Map<number, ContactEvent[]>> {
  const byEntry = new Map<number, ContactEvent[]>();
  if (waitingListIds.length === 0) return byEntry;
  await ensureSchema();
  const { rows } = await getPool().query<ContactEventRow>(
    `SELECT id::text, waiting_list_id, contacted_at, contacted_by, contacted_by_role,
            channel, outcome, note, slot_date::text, slot_time::text, appointment_id
       FROM waiting_list_contact_events
      WHERE waiting_list_id = ANY($1::int[])
      ORDER BY contacted_at DESC, id DESC`,
    [waitingListIds],
  );
  for (const row of rows) {
    const event = toContactEvent(row);
    const list = byEntry.get(event.waitingListId) ?? [];
    list.push(event);
    byEntry.set(event.waitingListId, list);
  }
  return byEntry;
}

/**
 * تسجيلُ محاولة اتصال — إضافةٌ لا كتابةٌ فوق.
 *
 * «نودي» كانت تقول «اتّصل أحدٌ ما» ولا تقول: أردّ؟ قبل؟ رفض هذا الموعد بعينه؟
 * كم محاولة؟ ومن اتّصل في كلٍّ منها؟ والمحاولةُ الثانية لا تمحو الأولى: من
 * يسأل بعد شهر «كم مرّةً كلّمناه؟» يجد جوابًا.
 */
export async function recordWaitingContact(
  waitingListId: number,
  input: {
    outcome: ContactOutcome; channel: ContactChannel; note?: string | null;
    slotDate?: string | null; slotTime?: string | null; appointmentId?: number | null;
  },
  actor: { actor: string; actorRole?: string | null },
): Promise<{ ok: true; event: ContactEvent } | { ok: false; message: string }> {
  await ensureSchema();
  const entry = await getWaitingEntry(waitingListId);
  if (!entry) return { ok: false, message: "الانتظار غير موجود." };

  const { rows } = await getPool().query<ContactEventRow>(
    `INSERT INTO waiting_list_contact_events
       (waiting_list_id, contacted_by, contacted_by_role, channel, outcome, note,
        slot_date, slot_time, appointment_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::time,$9)
     RETURNING id::text, waiting_list_id, contacted_at, contacted_by, contacted_by_role,
               channel, outcome, note, slot_date::text, slot_time::text, appointment_id`,
    [waitingListId, actor.actor, actor.actorRole ?? null, input.channel, input.outcome,
     input.note ? input.note.slice(0, 300) : null,
     input.slotDate || null, input.slotTime || null, input.appointmentId ?? null],
  );

  /* الحالة تتبع المحاولة ولا تُغلق القائمة من تلقاء نفسها: رفضُ موعدٍ ليس
     انسحابًا من الانتظار. و«نودي» تُرفع لتعرف الشاشة أنه كُلِّم. */
  if (OPEN_STATUSES.includes(entry.status)) {
    await getPool().query(
      `UPDATE waiting_list SET status = 'offered', offered_at = COALESCE(offered_at, NOW()),
              offered_by = COALESCE(offered_by, $2), updated_at = NOW()
        WHERE id = $1 AND status = 'waiting'`,
      [waitingListId, actor.actor],
    );
  }

  await recordAudit({
    action: "waiting_list.contact", entity: "waiting_list", entityId: String(waitingListId),
    entityLabel: entry.patientName ?? `#${waitingListId}`,
    actor: actor.actor, actorRole: actor.actorRole ?? null,
    details: { النتيجة: input.outcome, القناة: input.channel },
  }).catch(() => {});

  return { ok: true, event: toContactEvent(rows[0]) };
}

/**
 * تعديلُ تفضيلات الانتظار — بلا حذفٍ وإنشاءٍ من جديد.
 *
 * المريض يتّصل ويقول «صار الخميس لا يناسبني». وحذفُ صفِّه وإنشاءُ غيره يمحو
 * أقدميّته في الانتظار وسجلَّ الاتصال به — فيُعاقَب على أنه أبلغ.
 * ولذلك `created_at` لا يُمسّ هنا: عمرُ الانتظار ملكُه.
 */
export async function updateWaitingPreferences(
  id: number, input: Partial<WaitingEntryInput>,
  actor: { actor: string; actorRole?: string | null },
): Promise<WaitingWriteResult> {
  await ensureSchema();
  const before = await getWaitingEntry(id);
  if (!before) return { ok: false, message: "الانتظار غير موجود." };
  if (!OPEN_STATUSES.includes(before.status)) {
    return { ok: false, message: "لا تُعدَّل تفضيلات انتظارٍ مُغلق." };
  }

  const merged: WaitingEntryInput = {
    patientId: before.patientId,
    serviceId: input.serviceId === undefined ? before.serviceId : input.serviceId,
    doctorId: input.doctorId === undefined ? before.doctorId : input.doctorId,
    earliestDate: input.earliestDate === undefined ? before.earliestDate : input.earliestDate,
    latestDate: input.latestDate === undefined ? before.latestDate : input.latestDate,
    preferredPeriod: input.preferredPeriod ?? before.preferredPeriod,
    preferredShift: input.preferredShift ?? before.preferredShift,
    preferredDays: input.preferredDays ?? before.preferredDays,
    sameDayAvailable: input.sameDayAvailable ?? before.sameDayAvailable,
    urgency: input.urgency ?? before.urgency,
    durationMinutes: input.durationMinutes === undefined
      ? before.durationMinutes : input.durationMinutes,
    note: input.note === undefined ? before.note : input.note,
  };
  const problem = validateWaitingEntry(merged);
  if (problem) return { ok: false, message: problem };

  await getPool().query(
    `UPDATE waiting_list
        SET service_id = $2, doctor_id = $3, earliest_date = $4::date, latest_date = $5::date,
            preferred_period = $6, preferred_shift = $7, preferred_days = $8::smallint[],
            same_day_available = $9, urgency = $10, duration_minutes = $11, note = $12,
            updated_at = NOW()
      WHERE id = $1`,
    [id, merged.serviceId ?? null, merged.doctorId ?? null,
     merged.earliestDate || null, merged.latestDate || null, merged.preferredPeriod,
     merged.preferredShift ?? "any", merged.preferredDays ?? [],
     merged.sameDayAvailable ?? true, merged.urgency,
     merged.durationMinutes ?? null, merged.note ? merged.note.slice(0, 300) : null],
  );

  /* التدقيق يسجّل ما تغيّر وحده — سجلٌّ يقول «تغيّر شيءٌ ما» لا يُقرأ.
     ورفعُ الأولوية فعلٌ يُسأل عنه، فله سطرُه المستقلّ. */
  const changes: Record<string, unknown> = {};
  if (merged.urgency !== before.urgency) changes["الإلحاح"] = `${before.urgency} ← ${merged.urgency}`;
  if ((merged.serviceId ?? null) !== (before.serviceId ?? null)) changes["الخدمة"] = merged.serviceId ?? "عامة";
  if ((merged.doctorId ?? null) !== (before.doctorId ?? null)) changes["الطبيب"] = merged.doctorId ?? "أيّ طبيب";
  if (String(merged.preferredDays ?? []) !== String(before.preferredDays ?? [])) {
    changes["الأيام"] = (merged.preferredDays ?? []).join("،") || "أيّ يوم";
  }
  if ((merged.preferredShift ?? "any") !== (before.preferredShift ?? "any")) {
    changes["الوردية"] = merged.preferredShift ?? "any";
  }
  if ((merged.sameDayAvailable ?? true) !== (before.sameDayAvailable ?? true)) {
    changes["اليوم نفسه"] = merged.sameDayAvailable ? "متاح" : "غير متاح";
  }
  if (merged.urgency !== before.urgency) {
    await recordAudit({
      action: "waiting_list.priority_change", entity: "waiting_list", entityId: String(id),
      actor: actor.actor, actorRole: actor.actorRole ?? null,
      details: { من: before.urgency, إلى: merged.urgency },
    }).catch(() => {});
  }
  if (Object.keys(changes).length > 0) {
    await recordAudit({
      action: "waiting_list.update_preferences", entity: "waiting_list", entityId: String(id),
      entityLabel: before.patientName ?? `#${id}`,
      actor: actor.actor, actorRole: actor.actorRole ?? null, details: changes,
    }).catch(() => {});
  }

  const after = await getWaitingEntry(id);
  return after ? { ok: true, entry: after } : { ok: false, message: "تعذّر قراءة الانتظار بعد التعديل." };
}

/** مطالبةٌ حصرية بتحويل صفٍّ إلى موعد — يفوز بها واحد، وتسقط وحدها إن انهار. */
export async function claimWaitingForBooking(
  id: number, actor: string,
): Promise<{ ok: boolean; reason?: "not_open" | "claimed" | "not_found" }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number }>(
    `UPDATE waiting_list
        SET booking_claim_at = NOW(), booking_claim_by = $2, updated_at = NOW()
      WHERE id = $1 AND status = ANY($3::text[])
        AND (booking_claim_at IS NULL OR booking_claim_at < NOW() - INTERVAL '2 minutes')
      RETURNING id`,
    [id, actor, OPEN_STATUSES],
  );
  if (rows[0]) return { ok: true };
  const current = await getWaitingEntry(id);
  if (!current) return { ok: false, reason: "not_found" };
  return { ok: false, reason: OPEN_STATUSES.includes(current.status) ? "claimed" : "not_open" };
}

/** يُفكّ الختم حين يفشل الحجز — فيعود الصفّ منتظِرًا كما كان. */
export async function releaseWaitingClaim(id: number): Promise<void> {
  await ensureSchema();
  await getPool().query(
    `UPDATE waiting_list SET booking_claim_at = NULL, booking_claim_by = NULL
      WHERE id = $1 AND appointment_id IS NULL`,
    [id],
  );
}

/**
 * «حُجز» بعد أن يوجد الموعد — لا قبله ولا بدله.
 *
 * الحالة لا تصير «حُجز» إلا ومعها `appointment_id` حقيقيّ في الجملة نفسها،
 * فلا يوجد لحظةٌ يقول فيها الصفّ «حُجز» ولا موعد.
 */
export async function markWaitingBooked(
  id: number, appointmentId: number,
  actor: { actor: string; actorRole?: string | null },
): Promise<{ ok: boolean; alreadyBooked?: number }> {
  await ensureSchema();
  const { rows } = await getPool().query<{ id: number }>(
    `UPDATE waiting_list
        SET status = 'booked', appointment_id = $2, resolved_at = NOW(), resolved_by = $3,
            booking_claim_at = NULL, booking_claim_by = NULL, updated_at = NOW()
      WHERE id = $1 AND status = ANY($4::text[])
      RETURNING id`,
    [id, appointmentId, actor.actor, OPEN_STATUSES],
  );
  if (!rows[0]) {
    const current = await getWaitingEntry(id);
    return { ok: false, alreadyBooked: current?.appointmentId ?? undefined };
  }
  await recordAudit({
    action: "waiting_list.book", entity: "waiting_list", entityId: String(id),
    actor: actor.actor, actorRole: actor.actorRole ?? null,
    details: { الموعد: appointmentId },
  }).catch(() => {});
  return { ok: true };
}

