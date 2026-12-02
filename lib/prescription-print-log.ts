import type { SessionPayload } from "./auth";
import { getPool, insertAuditRow } from "./db";
import { revalidateSessionInTransaction } from "./session";
import { inStaffPatientScope } from "./staff-clinic-authority";
import { canPrintSavedPrescription } from "./staff-prescription-print";
import { withTransaction } from "./transactions";

export class PrescriptionPrintDenied extends Error {
  constructor(readonly status: 401 | 403 | 404) {
    super(status === 404 ? "الوصفة غير موجودة." : "لا تملك صلاحية طباعة الوصفة المحفوظة.");
  }
}

/** Serialize copy numbers per saved prescription. The transaction pins the
 * employee and patient scope before recording either the original or a reprint. */
export function recordPrescriptionPrint(id: number, session: SessionPayload) {
  return withTransaction(getPool(), async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('aqlan:prescription-print:' || $1::text, 0))", [id]);
    const current = await revalidateSessionInTransaction(session, client);
    if (!current) throw new PrescriptionPrintDenied(401);
    if (!canPrintSavedPrescription(current)) throw new PrescriptionPrintDenied(403);
    const { rows: [rx] } = await client.query<{ patient_id: number }>(
      "SELECT patient_id FROM prescriptions WHERE id=$1 FOR SHARE", [id]);
    if (!rx || !await inStaffPatientScope(current, rx.patient_id, client)) throw new PrescriptionPrintDenied(404);
    const { rows: [count] } = await client.query<{ previous: number }>(
      "SELECT COUNT(*)::int AS previous FROM document_prints WHERE doc_type='prescription' AND doc_id=$1", [String(id)]);
    await client.query("INSERT INTO document_prints(doc_type,doc_id,printed_by) VALUES('prescription',$1,$2)", [String(id), current.username]);
    if (count.previous > 0) {
      await insertAuditRow(client, { action: "document.reprint", entity: "prescription", entityId: id,
        details: { الطبعة_رقم: count.previous + 1 }, actor: current.username, actorRole: current.role });
    }
    if (current.expiresAt <= Date.now()) throw new PrescriptionPrintDenied(401);
    return count.previous;
  });
}
