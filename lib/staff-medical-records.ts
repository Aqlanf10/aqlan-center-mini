import { createHash } from "node:crypto";
import type { SessionPayload } from "./auth";
import { getMedicalRecordForReplay, getPool, insertAuditRow, recordVitals, saveMedicalHistory, type DbClient } from "./db";
import { deriveAlerts, type MedicalHistoryInput, type VitalsInput } from "./medical-history";
import { canAccessPatient } from "./patient-access";
import { revalidateSessionInTransaction } from "./session";
import { staffActionVisible } from "./staff-access-types";
import { withTransaction } from "./transactions";

export type MedicalSection = "medical-history" | "vitals";
type Command = { kind: "medical-history"; input: MedicalHistoryInput }
  | { kind: "vitals"; input: VitalsInput; options: { recordedDate?: string; medicalAlert?: string | null } };
export class MedicalRecordRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function medicalProfileAllows(session: SessionPayload, kind: MedicalSection, write = false) {
  const clinician = session.role === "admin" || session.role === "doctor";
  if (!clinician && session.role !== "assistant") return false;
  return staffActionVisible(session, `clinical.${kind}.view`, clinician)
    && (!write || staffActionVisible(session, `clinical.${kind}.record`, clinician));
}

export async function medicalPatientAllowed(session: SessionPayload, id: number, kind: MedicalSection, write = false, client?: DbClient) {
  if (!medicalProfileAllows(session, kind, write)) return false;
  const nativeWrite = write && session.role !== "assistant" && session.staffAccessOverrides?.[`clinical.${kind}.record`] !== true;
  if (client) return canAccessPatient(session, id, nativeWrite ? "canEditPatient" : undefined, client, "nowait");
  return nativeWrite ? canAccessPatient(session, id, "canEditPatient") : canAccessPatient(session, id);
}

export async function writeMedicalRecord(session: SessionPayload, patientId: number, command: Command, key?: unknown) {
  if (key !== undefined && (typeof key !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(key))) {
    throw new MedicalRecordRefusal(400, "مفتاح طلب الحفظ غير صالح.");
  }
  const denied = () => new MedicalRecordRefusal(403, "غير مصرح بتسجيل هذه البيانات.");
  const action = command.kind === "vitals" ? "patient.vitals" : "patient.medical_history";
  const fingerprint = createHash("sha256").update(JSON.stringify([patientId, command])).digest("hex");
  return withTransaction(getPool(), async client => {
    const patient = await client.query<{ medical_alert: string | null }>("SELECT medical_alert FROM patients WHERE id=$1 FOR UPDATE", [patientId]);
    const fresh = await revalidateSessionInTransaction(session, client);
    if (!fresh || !await medicalPatientAllowed(fresh, patientId, command.kind, true, client)) throw denied();
    if (!patient.rows[0]) throw new MedicalRecordRefusal(404, "ملف المريض غير متاح.");
    const alert = command.kind === "vitals" && command.options.medicalAlert !== undefined;
    if (alert && (fresh.role === "assistant" || !await canAccessPatient(fresh, patientId, "canEditPatient", client, "nowait"))) throw denied();
    if (typeof key === "string") {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`medical-record:${fresh.userId}:${key}`]);
      const { rows: [prior] } = await client.query<{ entity_id: string; action: string; details: { recordId: number; fingerprint: string } }>(
        `SELECT entity_id,action,details FROM audit_log WHERE entity='patient' AND action IN ('patient.medical_history','patient.vitals')
           AND details->>'staffUserId'=$1 AND details->>'requestKey'=$2 ORDER BY id DESC LIMIT 1`, [String(fresh.userId), key]);
      if (prior) {
        if (prior.action !== action || prior.entity_id !== String(patientId) || prior.details.fingerprint !== fingerprint)
          throw new MedicalRecordRefusal(409, "استُخدم مفتاح الطلب لقراءة أو استبيان مختلف.");
        const record = await getMedicalRecordForReplay(client, command.kind, patientId, prior.details.recordId);
        if (!record) throw new MedicalRecordRefusal(409, "تعذّر التحقق من النسخة المحفوظة.");
        return { ...record, ...(alert ? { medicalAlert: patient.rows[0].medical_alert } : {}), replayed: true };
      }
    }
    const saved = command.kind === "vitals" ? await recordVitals(patientId, command.input, fresh.username, command.options, client)
      : await saveMedicalHistory(patientId, command.input, fresh.username, client);
    if (!saved) throw new MedicalRecordRefusal(404, "ملف المريض غير متاح.");
    const details = "visitId" in saved ? { القراءة: saved.id, الزيارة: saved.visitId } : {
      النسخة: saved.id, الحساسية: saved.allergies.length, الأدوية: saved.medications.length,
      التنبيهات: deriveAlerts(saved).map(value => value.label), تأكيد_المريض: saved.patientConfirmed,
    };
    await insertAuditRow(client, {
      action, entity: "patient", entityId: patientId, actor: fresh.username, actorRole: fresh.role,
      details: { ...details, ...(key ? { requestKey: key, fingerprint, recordId: saved.id, staffUserId: fresh.userId } : {}) }
    });
    return { ...saved, ...(command.kind === "vitals" && alert ? { medicalAlert: command.options.medicalAlert } : {}), replayed: false };
  });
}
