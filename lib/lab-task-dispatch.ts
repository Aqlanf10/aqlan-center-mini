import "server-only";
import { getLabOrderById, getPool, getSettings, insertAuditRow } from "./db";
import type { SessionPayload } from "./auth";
import { revalidateSessionInTransaction } from "./session";
import { isAdmin } from "./roles";
import { toLabDispatchExternal } from "./lab";

export class LabTaskDispatchError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "LabTaskDispatchError";
  }
}

function unavailable(): never {
  throw new LabTaskDispatchError("not_found", 404, "الإرسالية غير متاحة لهذه المهمة.");
}

async function labDispatchTableExists(query: Pick<import("./db").DbClient, "query">["query"]): Promise<boolean> {
  const { rows } = await query<{ name: string | null }>(
    "SELECT to_regclass('public.lab_dispatch_task_grants')::text AS name",
  );
  return Boolean(rows[0]?.name);
}

/** Lists delegated lab order IDs assigned to the current active staff user on an active non-private task. */
export async function listTaskDispatches(session: SessionPayload, taskId: number): Promise<number[]> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const active = await revalidateSessionInTransaction(session, client);
    if (!active || !active.userId) {
      throw new LabTaskDispatchError("unauthorized", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
    }
    if (!(await labDispatchTableExists(client.query.bind(client)))) {
      await client.query("ROLLBACK");
      return [];
    }
    const { rows } = await client.query<{ order_id: number }>(
      `SELECT g.order_id
         FROM lab_dispatch_task_grants g
         JOIN hr_tasks t ON t.id = g.task_id AND t.assignee_user_id = g.user_id
         JOIN hr_staff s ON s.id = t.assignee_staff_id AND s.user_id = g.user_id AND s.work_status = 'active'
        WHERE NOT t.is_private
          AND t.status NOT IN ('completed', 'cancelled')
          AND g.task_id = $1
          AND g.user_id = $2
        ORDER BY g.order_id`,
      [taskId, active.userId],
    );
    await client.query("ROLLBACK");
    return rows.map((row) => row.order_id);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Grants or revokes courier print delegation for a specific task/order/staff assignment. Admin-only. */
export async function changeTaskDispatch(
  session: SessionPayload,
  taskId: number,
  orderId: number,
  staffId: number,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  if (!isAdmin(session.role)) {
    throw new LabTaskDispatchError("forbidden", 403, "إدارة تفويض طباعة الإرسالية للمدير وحده.");
  }
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const active = await revalidateSessionInTransaction(session, client);
    if (!active || !isAdmin(active.role)) {
      throw new LabTaskDispatchError("forbidden", 403, "انتهت الجلسة أو تغيرت الصلاحية.");
    }
    if (!(await labDispatchTableExists(client.query.bind(client)))) {
      throw new LabTaskDispatchError("schema_unavailable", 503, "ميزة تفويض الإرسالية للمهام غير مفعّلة بعد.");
    }
    const { rows: assigneeRows } = await client.query<{ user_id: number }>(
      `SELECT t.assignee_user_id AS user_id
         FROM hr_tasks t
         JOIN hr_staff s ON t.assignee_staff_id = s.id AND t.assignee_user_id = s.user_id
         JOIN users u ON u.id = s.user_id AND u.is_active = TRUE
        WHERE t.id = $1
          AND s.id = $2
          AND NOT t.is_private
          AND s.work_status = 'active'
          AND t.status NOT IN ('completed', 'cancelled')
        FOR UPDATE OF t FOR SHARE OF s, u`,
      [taskId, staffId],
    );
    const assignee = assigneeRows[0];
    if (!assignee) unavailable();
    const orderCheck = await client.query("SELECT 1 FROM lab_orders WHERE id = $1 FOR SHARE", [orderId]);
    if (!orderCheck.rows.length) unavailable();

    const changed = enabled
      ? await client.query(
          `INSERT INTO lab_dispatch_task_grants (task_id, order_id, user_id, granted_by_user_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (task_id, order_id, user_id) DO NOTHING
           RETURNING order_id`,
          [taskId, orderId, assignee.user_id, active.userId ?? null],
        )
      : await client.query(
          `DELETE FROM lab_dispatch_task_grants
            WHERE task_id = $1 AND order_id = $2 AND user_id = $3
            RETURNING order_id`,
          [taskId, orderId, assignee.user_id],
        );

    if (changed.rows.length) {
      await insertAuditRow(client, {
        action: "lab_order.clinical",
        entity: "hr_task",
        entityId: String(taskId),
        actor: active.username,
        actorRole: active.role,
        details: {
          subAction: enabled ? "lab_dispatch_grant" : "lab_dispatch_revoke",
          orderId,
          staffId,
        },
      });
    }
    await client.query("COMMIT");
    return { enabled };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Reads a single delegated lab dispatch sheet with patient identity redacted to reference-only (`patientName: null`). */
export async function readTaskDispatch(session: SessionPayload, taskId: number, orderId: number) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const active = await revalidateSessionInTransaction(session, client);
    if (!active || !active.userId) {
      throw new LabTaskDispatchError("unauthorized", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
    }
    if (!(await labDispatchTableExists(client.query.bind(client)))) unavailable();
    const { rows } = await client.query(
      `SELECT g.order_id
         FROM lab_dispatch_task_grants g
         JOIN hr_tasks t ON t.id = g.task_id AND t.assignee_user_id = g.user_id
         JOIN hr_staff s ON s.id = t.assignee_staff_id AND s.user_id = g.user_id AND s.work_status = 'active'
        WHERE NOT t.is_private
          AND t.status NOT IN ('completed', 'cancelled')
          AND g.task_id = $1
          AND g.user_id = $2
          AND g.order_id = $3
        FOR SHARE OF g, t, s`,
      [taskId, active.userId, orderId],
    );
    if (!rows.length) unavailable();
    const internal = await getLabOrderById(orderId);
    if (!internal) unavailable();
    const settings = await getSettings();
    await client.query("ROLLBACK");
    // A delegated courier ALWAYS receives reference-only identity regardless of print preferences.
    const order = { ...toLabDispatchExternal(internal, settings), patientName: null };
    return { order, settings };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
