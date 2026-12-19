import { ensureSchema, findUserByUsername, getPool, insertAuditRow } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { canAccessPatient } from "./patient-access";
import { withTransaction } from "./transactions";
import { validatePatient } from "./patient";
import { isPlainCapabilityRecord } from "./staff-permission-envelope";
import type { SessionPayload } from "./auth";

export class NameEditRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
export type NameCard = { id: number; patientNumber: string; fullName: string };
export function parseNameEdit(raw: unknown) {
  if (!isPlainCapabilityRecord(raw) || Object.keys(raw).some(k => !["expected", "changes"].includes(k))
    || !isPlainCapabilityRecord(raw.expected) || !isPlainCapabilityRecord(raw.changes)) return null;
  const { expected, changes } = raw;
  if (Object.keys(expected).join(",") !== "fullName" || typeof expected.fullName !== "string"
    || Object.keys(changes).join(",") !== "fullName" || typeof changes.fullName !== "string") return null;
  const validation = validatePatient({fullName: changes.fullName, phone: "", gender: "unknown"}, "9999-12-31");
  if (!validation.ok) return null;
  return { expected: { fullName: expected.fullName }, changes: { fullName: validation.value.fullName } };

}

/** New, reception-only command. The legacy patient/clinical writers are unchanged. */
export async function editReceptionPatientName(session: SessionPayload, id: number, input: NonNullable<ReturnType<typeof parseNameEdit>>) {
  await ensureSchema();
  return withTransaction(getPool(), async client => {
    await client.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [session.userId]);
    const current = await revalidateSessionInTransaction(session, client);
    const user = current ? await findUserByUsername(current.username, client) : null;
    if (!current || current.role !== "reception" || user?.permissions?.canEditPatientName !== true)
      throw new NameEditRefusal(403, "تعديل اسم المريض يحتاج إذن المالك الصريح.");
    if (!await canAccessPatient(current, id, undefined, client)) throw new NameEditRefusal(404, "الملف غير متاح.");
    const {rows: [before]} = await client.query<NameCard>(
      'SELECT id, patient_number AS "patientNumber", full_name AS "fullName" FROM patients WHERE id=$1 FOR UPDATE', [id]);
    if (!before) throw new NameEditRefusal(404, "الملف غير متاح.");
    if (before.fullName !== input.expected.fullName)
      throw new NameEditRefusal(409, "تغيّر اسم المريض. أعد تحميل الملف وراجع المسودة.");
    const next = { ...before, ...input.changes };
    const fields = (["fullName"] as const).filter(k => before[k] !== next[k]);
    if (!fields.length) return before;
    await client.query("UPDATE patients SET full_name=$2 WHERE id=$1", [id, next.fullName]);
    await insertAuditRow(client, { action: "patient.update", entity: "patient", entityId: id,
      actor: `user:${current.userId}`, actorRole: current.role,
      details: { operation: "reception-name", actorUserId: current.userId, fields,
        categories: ["identity"] } }, {requestMetadata:false});
    return next;
  });
}
