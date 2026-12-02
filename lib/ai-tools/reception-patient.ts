import { ensureSchema, getPool, searchPatients } from "../db";

interface ReceptionIdentity { id: number; fullName: string; patientNumber: string; phone: string | null }

/** Both existing desk assistant entry points use the same four identity fields. */
export async function receptionPatientLookup(identifier: string | number) {
  const term = String(identifier);
  const explicitId = typeof identifier === "number";
  const id = explicitId ? identifier : /^\d+$/.test(term) ? Number(term) : 0;
  let direct: ReceptionIdentity | undefined;
  if (Number.isSafeInteger(id) && id > 0 && id <= 2147483647 && (explicitId || id < 100000)) {
    await ensureSchema();
    const { rows } = await getPool().query<ReceptionIdentity>(
      'SELECT id, full_name AS "fullName", patient_number AS "patientNumber", phone FROM patients WHERE id=$1', [id]);
    direct = rows[0];
  }
  const rows = direct ? [direct] : explicitId ? [] : await searchPatients(term, 8, null, "identity");
  const matches = rows.map(({ id, fullName, patientNumber, phone }) => ({ id, fullName, patientNumber, phone }));
  const text = matches.length
    ? matches.map(row => `${row.fullName} — ${row.patientNumber}${row.phone ? " — " + row.phone : ""}`).join("\n")
      + "\nللتحصيل أو طباعة سند، افتح شاشة التحصيل للمريض."
    : "لم يُعثر على ملف مطابق.";
  return { matches, text };
}
