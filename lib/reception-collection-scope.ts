import type { DbClient } from "./db";

type Reader = Pick<DbClient, "query">;
export const COLLECTION_SCOPE_MESSAGE = "يتطلب التحصيل زيارة أو موعدًا للمريض اليوم، أو تكليفًا من الإدارة.";
export class CollectionScopeDenied extends Error {
  constructor(readonly status: 403 | 409 = 403) {
    super(status === 403 ? COLLECTION_SCOPE_MESSAGE : "يجري تحديث زيارة المريض أو موعده. أعد المحاولة بالمفتاح نفسه.");
  }
}

/** An assignment change waits for in-flight collections. Concurrent collections keep
 * the payment writers' existing lock order and idempotency behaviour. */
export async function lockCollectionAssignment(db: Reader, patientId: number, mode: "read" | "change") {
  const fn = mode === "change" ? "pg_advisory_xact_lock" : "pg_advisory_xact_lock_shared";
  await db.query(`SELECT ${fn}(hashtextextended('aqlan:reception-collection:' || $1::text, 0))`, [patientId]);
}

export async function receptionCollectionAllowed(db: Reader, patientId: number, username: string, timeZone: string, lock = false, confirm = false) {
  if (!Number.isSafeInteger(patientId) || patientId < 1 || !username) return false;
  if (lock) await lockCollectionAssignment(db, patientId, "read");
  // Take eligibility row locks only after financial locks. NOWAIT rolls back a
  // simultaneous schedule change without putting a visit lock ahead of the shift.
  const share = confirm ? "FOR SHARE NOWAIT" : "";
  const { rows } = await db.query<{ allowed: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM patients p JOIN users u ON u.username=$2 AND u.role='reception' AND u.is_active
    WHERE p.id=$1 AND (
      EXISTS (SELECT 1 FROM visits v WHERE v.patient_id=p.id AND v.status <> 'cancelled'
        AND (v.arrived_at AT TIME ZONE $3)::date=(statement_timestamp() AT TIME ZONE $3)::date ${share})
      OR EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id=p.id AND a.status IN ('booked','arrived','done')
        AND a.scheduled_date=(statement_timestamp() AT TIME ZONE $3)::date ${share})
      OR (SELECT log.action='collection.assign' FROM audit_log log
          WHERE log.entity='patient' AND log.entity_id=p.id::text AND log.actor_role='admin'
            AND log.action IN ('collection.assign','collection.revoke') AND log.details->>'collectorId'=u.id::text
            AND log.details->>'patientNumber'=p.patient_number AND log.created_at>=GREATEST(p.created_at,u.created_at)
          ORDER BY log.id DESC LIMIT 1)
    ) ${confirm ? "FOR SHARE OF u NOWAIT" : ""}
  ) AS allowed`, [patientId, username, timeZone]);
  return rows[0]?.allowed === true;
}

export async function requireCollectionScope(db: Reader, role: string | null | undefined, patientId: number, username: string, timeZone: string, confirm = false) {
  if (role !== "reception") return;
  try {
    if (!await receptionCollectionAllowed(db, patientId, username, timeZone, true, confirm)) throw new CollectionScopeDenied();
  } catch (error) {
    if ((error as { code?: string })?.code === "55P03") throw new CollectionScopeDenied(409);
    throw error;
  }
}
