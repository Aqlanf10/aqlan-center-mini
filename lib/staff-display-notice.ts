import type { SessionPayload } from "./auth";
import { getPool, insertAuditRow, invalidateSettingsCache, type DbClient } from "./db";
import { schedulingKeys as key } from "./staff-access-clinical-full";
import { StaffAccessError } from "./staff-access-error";
import { schedulingAllowed, schedulingIdentity, schedulingRead } from "./staff-scheduling";
import { withTransaction } from "./transactions";

const setting = "display.delay_notice";

async function readNotice(client: DbClient, lock = false) {
  const { rows: [row] } = await client.query<{ value: string; version: string }>(
    `SELECT value, updated_at::text AS version FROM settings WHERE key = $1${lock ? " FOR UPDATE" : ""}`, [setting]);
  return { on: row?.value === "true", version: row?.version ?? null };
}

export function readStaffNotice(session: SessionPayload) {
  return schedulingRead(session, key.notice, async (client, current) => ({
    ...await readNotice(client), canEdit: schedulingAllowed(current, key.toggle),
  }));
}

export async function writeStaffNotice(session: SessionPayload, on: boolean, expected?: string | null) {
  const result = await withTransaction(getPool(), async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["setting:" + setting]);
    const prior = await readNotice(client, true);
    const current = await schedulingIdentity(client, session, key.toggle);
    if (expected !== undefined && prior.version !== expected) {
      throw new StaffAccessError(409, "notice-changed", "تغيّر إشعار التأخير؛ حدّث الصفحة وأعد المحاولة.");
    }
    if (prior.on === on) return { ok: true, ...prior };
    const { rows: [version] } = await client.query<{ stamp: string }>(
      `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value, updated_at = clock_timestamp() RETURNING updated_at::text AS stamp`, [setting, String(on)]);
    await insertAuditRow(client, { action: "display.delay_notice", actor: current.username, actorRole: current.role,
      details: { القيمة: on ? "مفعّلة" : "متوقفة" } });
    return { ok: true, on, version: version.stamp };
  });
  invalidateSettingsCache();
  return result;
}
