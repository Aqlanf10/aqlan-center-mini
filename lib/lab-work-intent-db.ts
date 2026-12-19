import { createHash } from "node:crypto";
import type { DbClient } from "./db";
import type { SessionPayload } from "./auth";
import { revalidateSessionInTransaction } from "./session";
import { canAccessPatient } from "./patient-access";

type QueryDb = Pick<DbClient, "query">;

export class LabWorkIntentError extends Error {
  readonly status: number;
  constructor(
    readonly code: string,
    messageOrStatus: string | number = 409,
    status = 409,
  ) {
    super(
      typeof messageOrStatus === "string"
        ? messageOrStatus
        : "تغيّر ارتباط عمل المختبر؛ حدّث البيانات وراجع المصدر دون إنشاء طلب مكرر.",
    );
    this.status = typeof messageOrStatus === "number" ? messageOrStatus : status;
  }
}

function fail(code: string, status = 409): never {
  throw new LabWorkIntentError(code, status);
}

const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");

export interface LabWorkReceipt {
  intentId: string;
  orderId: number | null;
  revision: number;
  memberIds: string[];
}

export type LabWorkCommandResult =
  | { outcome: "applied"; labWork: LabWorkReceipt[] }
  | { outcome: "rejected"; code: string };

export interface LabWorkCommandContext {
  patientId: number;
  sourceKind: "visit" | "invoice";
  sourceId: number;
  session: SessionPayload;
  requestKey: string;
  requestHash: string;
}

/** Read-only and default-off; never installs or repairs schema. */
export async function labWorkIntentSupported(db: QueryDb): Promise<boolean> {
  const { rows } = await db.query<{ name: string | null }>(
    "SELECT to_regclass('public.lab_work_intent_schema')::text AS name",
  );
  if (!rows[0]?.name) return false;
  const marker = await db.query<{ version: number }>(
    "SELECT version FROM lab_work_intent_schema WHERE singleton = TRUE",
  );
  return marker.rows.length === 1 && marker.rows[0].version === 1;
}

function checkContext(input: Pick<LabWorkCommandContext, "patientId" | "sourceId" | "requestHash" | "requestKey">) {
  if (
    !positive(input.patientId) ||
    !positive(input.sourceId) ||
    !/[\s\S]/.test(input.requestHash) ||
    !/^[A-Za-z0-9._:-]{8,128}$/.test(input.requestKey)
  ) {
    fail("invalid_command", 400);
  }
}

/** Reads an actor-bound idempotent lab work command receipt inside the caller's transaction. */
export async function readLabWorkCommandInTransaction(
  client: DbClient,
  input: LabWorkCommandContext,
): Promise<LabWorkCommandResult | null> {
  checkContext(input);
  const active = await revalidateSessionInTransaction(input.session, client);
  if (
    !active ||
    !["admin", "doctor"].includes(active.role) ||
    !positive(active.userId) ||
    !(await canAccessPatient(active, input.patientId, undefined, client, "nowait"))
  ) {
    fail("unauthorized", 403);
  }
  const lock = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS locked",
    [`lab-work:${active.userId}`, input.requestKey],
  );
  if (lock.rows[0]?.locked !== true) fail("command_busy");
  const { rows } = await client.query<{
    patient_id: number;
    source_kind: string;
    source_id: number;
    request_hash: string;
    result: { outcome?: string; code?: string; labWork?: LabWorkReceipt[] };
  }>(
    "SELECT patient_id, source_kind, source_id, request_hash, result FROM lab_work_commands WHERE actor_user_id = $1 AND request_key = $2",
    [active.userId, input.requestKey],
  );
  const saved = rows[0];
  if (!saved) return null;
  if (
    saved.patient_id !== input.patientId ||
    saved.source_kind !== input.sourceKind ||
    saved.source_id !== input.sourceId ||
    saved.request_hash !== hash(input.requestHash)
  ) {
    fail("idempotency_conflict");
  }
  if (saved.result?.outcome === "rejected") {
    if (typeof saved.result.code !== "string" || !/^[a-z][a-z0-9_]{0,95}$/.test(saved.result.code)) {
      fail("invalid_receipt");
    }
    return { outcome: "rejected", code: saved.result.code };
  }
  if (
    !saved.result ||
    ![undefined, "applied"].includes(saved.result.outcome) ||
    !Array.isArray(saved.result.labWork)
  ) {
    fail("invalid_receipt");
  }
  return { outcome: "applied", labWork: saved.result.labWork };
}
