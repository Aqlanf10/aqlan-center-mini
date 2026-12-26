import type { Allergy, AsaClass, Answer, MedicalHistoryInput, Medication, VitalsInput } from "../medical-history";
import { ensureSchema, getPool, CLINIC_TIME_ZONE } from "../db";

/* ───────────── (PAT-2) التاريخ الطبي المنظَّم والعلامات الحيوية ───────────── */

export interface MedicalHistoryRecord extends MedicalHistoryInput {
  id: number;
  patientId: number;
  recordedBy: string;
  recordedAt: string;
}

interface MedicalHistoryRow {
  id: number; patient_id: number; answers: Record<string, Answer>; allergies: Allergy[]; medications: Medication[];
  asa_class: string | null; blood_group: string | null; notes: string | null; patient_confirmed: boolean;
  recorded_by: string; recorded_at: Date;
}

const toMedicalHistory = (row: MedicalHistoryRow): MedicalHistoryRecord => ({
  id: row.id,
  patientId: row.patient_id,
  answers: row.answers ?? {},
  allergies: Array.isArray(row.allergies) ? row.allergies : [],
  medications: Array.isArray(row.medications) ? row.medications : [],
  asaClass: (row.asa_class as AsaClass | null) ?? null,
  bloodGroup: row.blood_group,
  notes: row.notes,
  patientConfirmed: row.patient_confirmed,
  recordedBy: row.recorded_by,
  recordedAt: row.recorded_at.toISOString(),
});

/** نسخةٌ جديدة من التاريخ الطبي — لا يُعدَّل ما قبلها. null إن لم يوجد المريض. */
export async function saveMedicalHistory(patientId: number, input: MedicalHistoryInput, recordedBy: string): Promise<MedicalHistoryRecord | null> {
  await ensureSchema();
  const { rows } = await getPool().query<MedicalHistoryRow>(
    `INSERT INTO patient_medical_history
       (patient_id, answers, allergies, medications, asa_class, blood_group, notes, patient_confirmed, recorded_by)
     SELECT $1, $2::jsonb, $3::jsonb, $4::jsonb, $5::text, $6::text, $7::text, $8, $9
      WHERE EXISTS (SELECT 1 FROM patients WHERE id = $1)
     RETURNING *`,
    [patientId, JSON.stringify(input.answers), JSON.stringify(input.allergies), JSON.stringify(input.medications),
      input.asaClass, input.bloodGroup, input.notes, input.patientConfirmed, recordedBy],
  );
  return rows[0] ? toMedicalHistory(rows[0]) : null;
}

/** آخر نسخ التاريخ الطبي (الأحدث أولًا). */
export async function listMedicalHistory(patientId: number, limit = 20): Promise<MedicalHistoryRecord[]> {
  await ensureSchema();
  const { rows } = await getPool().query<MedicalHistoryRow>(
    `SELECT * FROM patient_medical_history WHERE patient_id = $1 ORDER BY id DESC LIMIT $2`,
    [patientId, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map(toMedicalHistory);
}

export interface VitalsRecord extends VitalsInput {
  id: number;
  patientId: number;
  visitId: number | null;
  recordedBy: string;
  recordedAt: string;
}

interface VitalsRow {
  id: number; patient_id: number; visit_id: number | null; bp_systolic: number | null; bp_diastolic: number | null;
  pulse: number | null; temperature: string | null; spo2: number | null; glucose: number | null; weight_kg: string | null;
  recorded_by: string; recorded_at: Date;
}

const toVitals = (row: VitalsRow): VitalsRecord => ({
  id: row.id, patientId: row.patient_id, visitId: row.visit_id,
  bpSystolic: row.bp_systolic, bpDiastolic: row.bp_diastolic, pulse: row.pulse,
  temperature: row.temperature === null ? null : Number(row.temperature),
  spo2: row.spo2, glucose: row.glucose,
  weightKg: row.weight_kg === null ? null : Number(row.weight_kg),
  recordedBy: row.recorded_by, recordedAt: row.recorded_at.toISOString(),
});

/** قراءة علاماتٍ حيوية — تُربط بزيارة المريض المفتوحة اليوم إن وُجدت. */
export async function recordVitals(
  patientId: number, input: VitalsInput, recordedBy: string,
  options: { recordedDate?: string; medicalAlert?: string | null } = {},
): Promise<VitalsRecord | null> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const patient = await client.query("SELECT id FROM patients WHERE id = $1 FOR UPDATE", [patientId]);
    if (!patient.rowCount) {
      await client.query("ROLLBACK");
      return null;
    }
    const { rows } = await client.query<VitalsRow>(
    `INSERT INTO patient_vitals
       (patient_id, visit_id, bp_systolic, bp_diastolic, pulse, temperature, spo2, glucose, weight_kg, recorded_by, recorded_at)
     SELECT $1,
            (SELECT v.id FROM visits v WHERE v.patient_id = $1 AND v.signed_at IS NULL
                AND (v.arrived_at AT TIME ZONE $10)::date = COALESCE($11::date, (NOW() AT TIME ZONE $10)::date)
              ORDER BY v.id DESC LIMIT 1),
            $2, $3, $4, $5, $6, $7, $8, $9,
            CASE WHEN $11::date IS NULL THEN NOW() ELSE ($11::date::timestamp AT TIME ZONE $10) END
     RETURNING *`,
    [patientId, input.bpSystolic, input.bpDiastolic, input.pulse, input.temperature, input.spo2, input.glucose,
      input.weightKg, recordedBy, CLINIC_TIME_ZONE, options.recordedDate ?? null],
    );
    if (options.medicalAlert !== undefined) {
      await client.query("UPDATE patients SET medical_alert = $2 WHERE id = $1", [patientId, options.medicalAlert]);
    }
    await client.query("COMMIT");
    return toVitals(rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listVitals(patientId: number, limit = 10): Promise<VitalsRecord[]> {
  await ensureSchema();
  const { rows } = await getPool().query<VitalsRow>(
    `SELECT * FROM patient_vitals WHERE patient_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT $2`,
    [patientId, Math.min(Math.max(limit, 1), 100)],
  );
  return rows.map(toVitals);
}

