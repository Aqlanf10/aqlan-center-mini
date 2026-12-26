import { buildSuggestions, sanitizeRxItems, type InstructionsLang, type PrescriptionDraft, type RxItem, type SuggestionItem } from "../prescription";
import { ensureSchema, getPool, recordAudit } from "../db";

// ─── الوصفات الموثّقة (من مستودع الوكيل الآخر) ───────────────────────────────


export interface PrescriptionRecord {
  id: number;
  patientId: number;
  visitId: number | null;
  diagnosis: string | null;
  notes: string | null;
  instructionsLang: InstructionsLang;
  items: RxItem[];
  status: "active" | "void";
  voidReason: string | null;
  voidedBy: string | null;
  voidedAt: string | null;
  createdBy: string;
  /** جهة الطبيب الصادرة منه الوصفة — من سجل المستخدم الخادميّ لا من العميل (P0.8). */
  doctorPartyId: number | null;
  /** Optional historical treating-doctor snapshot, available on saved-document reads only. */
  prescribingDoctorName?: string | null;
  createdAt: string;
}

interface PrescriptionRow {
  id: number; patient_id: number; visit_id: number | null; diagnosis: string | null;
  notes: string | null; instructions_lang: string; items: unknown; status: string;
  void_reason: string | null; voided_by: string | null; voided_at: Date | null;
  created_by: string; doctor_party_id: number | null; created_at: Date;
}

const toPrescription = (row: PrescriptionRow): PrescriptionRecord => ({
  id: row.id,
  patientId: row.patient_id,
  visitId: row.visit_id,
  diagnosis: row.diagnosis,
  notes: row.notes,
  instructionsLang: (row.instructions_lang === "ar" || row.instructions_lang === "en"
    ? row.instructions_lang : "both") as InstructionsLang,
  items: sanitizeRxItems(row.items),
  status: row.status === "void" ? "void" : "active",
  voidReason: row.void_reason,
  voidedBy: row.voided_by,
  voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
  createdBy: row.created_by,
  doctorPartyId: row.doctor_party_id ?? null,
  createdAt: row.created_at.toISOString(),
});

const PRESCRIPTION_COLUMNS = `id, patient_id, visit_id, diagnosis, notes, instructions_lang,
       items, status, void_reason, voided_by, voided_at, created_by, doctor_party_id, created_at`;

/**
 * يحفظ الوصفة كوثيقة — مجمّدة لحظة إصدارها.
 *
 * الفحص جرى في المنطق الخالص (`checkPrescriptionDraft`) قبل الوصول هنا، فما
 * يصل إمّا سليمٌ أو يُرفض بالرسالة نفسها التي تقول ما نقص.
 */
export async function savePrescription(
  draft: PrescriptionDraft,
  actor: string,
  doctorPartyId?: number | null,
): Promise<PrescriptionRecord> {
  await ensureSchema();
  const { rows } = await getPool().query<PrescriptionRow>(
    `INSERT INTO prescriptions
       (patient_id, visit_id, diagnosis, notes, instructions_lang, items, created_by, doctor_party_id, prescribing_doctor_name)
     VALUES ($1, $2::int, $3, $4, $5, $6::jsonb, $7, $8::int,
       (SELECT NULLIF(btrim(name), '') FROM parties WHERE id = $8::int AND kind = 'doctor'))
     RETURNING ${PRESCRIPTION_COLUMNS}`,
    [draft.patientId, draft.visitId, draft.diagnosis, draft.notes,
      draft.instructionsLang, JSON.stringify(draft.items), actor,
      Number.isInteger(doctorPartyId) && (doctorPartyId as number) > 0 ? doctorPartyId : null],
  );
  const record = toPrescription(rows[0]);
  void recordAudit({
    action: "prescription.create", entity: "prescription", entityId: record.id,
    entityLabel: `وصفة للمريض #${record.patientId}`,
    details: { المريض: record.patientId, الأدوية: record.items.map((item) => item.name).join("، ") },
    actor,
  });
  return record;
}

export async function getPrescription(id: number): Promise<PrescriptionRecord | null> {
  await ensureSchema();
  // Older reviewed Rx releases stored a dedicated prescribing-name snapshot.
  // The current schema need not have that additive column: read its value only
  // when present, without a schema change or a fallback to the account/party.
  const { rows } = await getPool().query<PrescriptionRow & { prescribing_doctor_name: string | null }>(
    `SELECT ${PRESCRIPTION_COLUMNS},
       CASE WHEN jsonb_typeof(to_jsonb(rx)->'prescribing_doctor_name') = 'string'
            THEN to_jsonb(rx)->>'prescribing_doctor_name' END AS prescribing_doctor_name
      FROM prescriptions AS rx WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  return row ? { ...toPrescription(row), prescribingDoctorName: row.prescribing_doctor_name?.trim() || null } : null;
}

/** وصفات المريض — الفاعلة ثم المبطلة، الأحدث أولًا. */
export async function listPatientPrescriptions(
  patientId: number,
  limit = 50,
): Promise<PrescriptionRecord[]> {
  await ensureSchema();
  const { rows } = await getPool().query<PrescriptionRow>(
    `SELECT ${PRESCRIPTION_COLUMNS} FROM prescriptions
      WHERE patient_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [patientId, limit],
  );
  return rows.map(toPrescription);
}

/**
 * إبطالٌ موثَّق بسببه — لا حذف ولا تعديل.
 *
 * المريض خرج بنسخته، فتعديل المحفوظ يجعل نسختين تقولان شيئين؛ والصحيح أن تبقى
 * الأولى في السجل مع سبب إبطالها واسم من أبطلها، وتُكتب وصفةٌ جديدة مكانها.
 */
export async function voidPrescription(input: {
  id: number; reason: string; actor: string;
  patientId?: number | null;
  issuingDoctorPartyId?: number | null;
}, voidingDoctorPartyId?: number | null): Promise<{ ok: true } | { ok: false; message: string }> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ status: string; patient_id: number }>(
      `SELECT status, patient_id FROM prescriptions WHERE id = $1 FOR UPDATE`,
      [input.id],
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, message: "الوصفة غير موجودة." };
    }
    if (rows[0].status === "void") {
      await client.query("ROLLBACK");
      return { ok: false, message: "هذه الوصفة مُبطلة أصلًا." };
    }
    await client.query(
      `UPDATE prescriptions SET status = 'void', void_reason = $2, voided_by = $3, voided_at = NOW()
        WHERE id = $1`,
      [input.id, input.reason, input.actor],
    );
    await client.query("COMMIT");
    void recordAudit({
      action: "prescription.void", entity: "prescription", entityId: input.id,
      entityLabel: `وصفة للمريض #${rows[0].patient_id}`,
      details: {
        السبب: input.reason,
        المريض: input.patientId ?? rows[0].patient_id,
        جهة_المصدر: input.issuingDoctorPartyId ?? null,
        جهة_المبطل: Number.isInteger(voidingDoctorPartyId) ? voidingDoctorPartyId : null,
        مستخدم_المبطل: input.actor,
      },
      actor: input.actor,
    });
    return { ok: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * اقتراحات مما سبق وصفه للمريض — من وصفاته الفاعلة لا المبطلة.
 *
 * تُرتّب بالأحدث أولًا ثم بالأكثر تكرارًا، وتُعرض للطبيب كرقائقٍ يقلّل بها
 * النقر. **ولا تُفرض**: التكرار الإداري المريح ليس قرارًا سريريًّا.
 */
export async function prescribedBefore(patientId: number): Promise<SuggestionItem[]> {
  const active = (await listPatientPrescriptions(patientId))
    .filter((record) => record.status === "active" && record.items.length > 0);
  return buildSuggestions(
    active.map((record) => ({ items: record.items, createdAt: record.createdAt })),
  );
}

