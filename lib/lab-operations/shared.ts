import "server-only";
import { insertAuditRow, type DbClient } from "../db";
import { CLINIC_ZONE_FALLBACK } from "../clinicZone";
import { clinicDateString } from "../schedule";
import {
  LAB_CUSTODY_STAGES,
  type LabCustodyStageCode,
  type LabExceptionCode,
  type LabPieceLocation,
  type LabResponsibilityRole,
} from "../lab-operations-custody-types";

export class LabOperationsCustodyError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LabOperationsCustodyError";
  }
}

export interface LabCustodyActor {
  readonly userId: number;
  readonly username: string;
  readonly displayName?: string | null;
  readonly role: string;
  readonly isOwner?: boolean;
  readonly mayCloseClinical?: boolean;
  readonly mayCancelOrder?: boolean;
  readonly mayBookAppointment?: boolean;
  readonly mayResolveOwnerExceptions?: boolean;
  readonly canAccessPatient?: (patientId: number) => Promise<boolean>;
}

export const clinicTodayYmd = () => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK);

export function dateYmd(value: Date | string | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  return String(value).slice(0, 10);
}

export function stageLabel(code: LabCustodyStageCode): string {
  return LAB_CUSTODY_STAGES.find((s) => s.code === code)?.labelAr ?? code;
}

export function cleanText(value: unknown, max = 300): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function positiveInt(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

export function labCurrentReceiptSql(alias: string, stage: "try_in_receive" | "final_receive"): string {
  return `(${alias}.piece_location = 'clinic_drawer' AND NULLIF(TRIM(${alias}.storage_drawer), '') IS NOT NULL AND NULLIF(TRIM(${alias}.storage_slot), '') IS NOT NULL AND EXISTS (SELECT 1 FROM lab_custody_handoffs h WHERE h.lab_order_id = ${alias}.id AND h.cycle_no = ${alias}.current_cycle_no AND h.stage_code = '${stage}' AND h.applicability = 'recorded' AND h.location_after = 'clinic_drawer'))`;
}

export async function insertAuditTx(
  client: DbClient,
  action: "lab_order.clinical" | "lab_order.cancel" | "lab.update",
  entity: string,
  entityId: string | number,
  entityLabel: string,
  details: Record<string, unknown>,
  actor: LabCustodyActor,
): Promise<void> {
  await insertAuditRow(client, {
    action,
    entity,
    entityId,
    entityLabel,
    details,
    actor: actor.username,
    actorRole: actor.role,
  });
}

export async function insertLabTrackingTx(
  client: DbClient,
  orderId: number,
  action: string,
  fromStatus: string | null,
  toStatus: string | null,
  notes: string | null,
  actor: LabCustodyActor,
): Promise<void> {
  await client.query(
    `INSERT INTO lab_order_tracking (lab_order_id, action, from_status, to_status, notes, actor, actor_role)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [orderId, action, fromStatus, toStatus, notes, actor.username, actor.role],
  );
}

export async function resolveActiveUser(client: Pick<DbClient, "query">, userId: number): Promise<{ id: number; name: string }> {
  const { rows } = await client.query<{ id: number; name: string }>(
    `SELECT id, COALESCE(NULLIF(TRIM(display_name), ''), username) AS name
       FROM users
      WHERE id = $1 AND is_active = TRUE`,
    [userId],
  );
  if (!rows[0]) {
    throw new LabOperationsCustodyError("invalid_responsible_user", 400, "المسؤول المحدّد غير موجود أو حسابه غير نشط.");
  }
  return rows[0];
}

export async function resolveSubstituteFor(
  client: Pick<DbClient, "query">,
  orderId: number,
  roleKind: LabResponsibilityRole,
  primaryUserId: number | null,
): Promise<{ effectiveUserId: number | null; effectiveName: string | null; reason: string | null }> {
  if (!primaryUserId) return { effectiveUserId: null, effectiveName: null, reason: null };
  const { rows } = await client.query<{
    substitute_user_id: number;
    substitute_name: string;
    reason: string;
  }>(
    `SELECT h.substitute_user_id,
            COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS substitute_name,
            h.reason
       FROM lab_responsibility_handovers h
       JOIN users u ON u.id = h.substitute_user_id AND u.is_active = TRUE
      WHERE h.role_kind = $1
        AND h.primary_user_id = $2
        AND (h.lab_order_id IS NULL OR h.lab_order_id = $3)
        AND h.closed_at IS NULL
        AND h.effective_from <= NOW()
        AND (h.effective_to IS NULL OR h.effective_to > NOW())
      ORDER BY (h.lab_order_id IS NOT NULL) DESC, h.id DESC
      LIMIT 1`,
    [roleKind, primaryUserId, orderId],
  );
  if (rows[0]) {
    return { effectiveUserId: rows[0].substitute_user_id, effectiveName: rows[0].substitute_name, reason: rows[0].reason };
  }
  const { rows: primaryRows } = await client.query<{ name: string }>(
    `SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) AS name FROM users WHERE id = $1`,
    [primaryUserId],
  );
  return { effectiveUserId: primaryUserId, effectiveName: primaryRows[0]?.name ?? null, reason: null };
}

export async function openOrTouchExceptionTx(
  client: DbClient,
  input: {
    orderId: number;
    code: LabExceptionCode;
    severity: "info" | "warning" | "critical";
    escalatedToOwner?: boolean;
    assignedUserId?: number | null;
    summary: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  const { rows } = await client.query<{ id: number }>(
    `SELECT id FROM lab_exceptions WHERE lab_order_id = $1 AND exception_code = $2 AND status IN ('open','acknowledged') LIMIT 1`,
    [input.orderId, input.code],
  );
  if (rows[0]) {
    await client.query(
      `UPDATE lab_exceptions
          SET severity = CASE WHEN $2 = 'critical' OR severity = 'critical' THEN 'critical' ELSE $2 END,
              escalated_to_owner = escalated_to_owner OR $3,
              assigned_user_id = COALESCE($4, assigned_user_id),
              summary = $5,
              details = $6::jsonb
        WHERE id = $1`,
      [rows[0].id, input.severity, input.escalatedToOwner === true, input.assignedUserId ?? null, input.summary, JSON.stringify(input.details ?? {})],
    );
    return;
  }
  await client.query(
    `INSERT INTO lab_exceptions (lab_order_id, exception_code, severity, escalated_to_owner, assigned_user_id, summary, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [input.orderId, input.code, input.severity, input.escalatedToOwner === true, input.assignedUserId ?? null, input.summary, JSON.stringify(input.details ?? {})],
  );
}

export async function resolveExceptionsTx(
  client: DbClient,
  orderId: number,
  codes: readonly LabExceptionCode[],
  actor: LabCustodyActor,
  note: string,
): Promise<void> {
  if (!codes.length) return;
  await client.query(
    `UPDATE lab_exceptions
        SET status = 'resolved',
            resolved_at = NOW(),
            resolved_by_user_id = $3,
            resolution_note = $4
      WHERE lab_order_id = $1
        AND exception_code = ANY($2::text[])
        AND status IN ('open','acknowledged')`,
    [orderId, [...codes], actor.userId, note],
  );
}

export function isLegacyCustody(order: { requires_try_in: boolean | null; piece_location: LabPieceLocation | null }) {
  return order.requires_try_in === null && order.piece_location === null;
}

export function hasPhysicalDrawer(order: { piece_location: LabPieceLocation | null; storage_drawer: string | null; storage_slot: string | null }) {
  return order.piece_location === "clinic_drawer" && Boolean(order.storage_drawer?.trim() && order.storage_slot?.trim());
}

export async function hasCurrentClinicReceipt(
  client: Pick<DbClient, "query">,
  order: { id: number; current_cycle_no: number; piece_location: LabPieceLocation | null; storage_drawer: string | null; storage_slot: string | null },
  stage: "try_in_receive" | "final_receive",
) {
  if (!hasPhysicalDrawer(order)) return false;
  const { rows } = await client.query<{ id: number }>(
    `SELECT id FROM lab_custody_handoffs WHERE lab_order_id = $1 AND cycle_no = $2 AND stage_code = $3
      AND applicability = 'recorded' AND location_after = 'clinic_drawer' LIMIT 1`,
    [order.id, order.current_cycle_no, stage],
  );
  return Boolean(rows[0]);
}
