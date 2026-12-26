import { NextResponse } from "next/server";
import { ensureSchema, getPool, insertAuditRow, usesSharedLocalDatabaseConnection } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";
import { isPlainCapabilityRecord } from "@/lib/staff-permission-envelope";
import { auditStaffPermissionWrite } from "@/lib/staff-revocation-delivery";
import { isRole } from "@/lib/roles";
import {
  FULL_BACKUP_GRANT_KEY, FULL_BACKUP_GRANT_SELECT, FULL_BACKUP_NO_STORE,
  fullBackupGrantMatches, fullBackupGrantRevision, makeFullBackupGrant, type FullBackupGrantRow,
} from "@/lib/full-backup-grant";

export const dynamic = "force-dynamic";
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: FULL_BACKUP_NO_STORE });
const denied = () => reply({ message: "منح وسحب صلاحية النسخ الكامل للمالك الموثّق فقط." }, 403);
const unavailable = () => reply({ message: "تعذّر التحقق من الصلاحية أو حفظها الآن." }, 503);
const invalid = () => reply({ message: "تحقّق من الحساب وسبب التغيير." }, 400);
type Context = { params: Promise<{ id: string }> };
async function targetId(context: Context) {
  const { id } = await context.params;
  return /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647 ? Number(id) : null;
}

export async function GET(_request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return reply({ message: "انتهت الجلسة." }, 401);
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId) return denied();
    const id = await targetId(context);
    if (id === null || id === session.userId) return invalid();
    await ensureSchema();
    const { rows: [row] } = await getPool().query<FullBackupGrantRow>(FULL_BACKUP_GRANT_SELECT + " WHERE id=$1", [id]);
    if (!row || !row.is_active || !isRole(row.role)) return reply({ message: "الحساب غير متاح." }, 409);
    return reply({ staffId: id, granted: fullBackupGrantMatches(row, owner), revision: fullBackupGrantRevision(row) });
  } catch { return unavailable(); }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return reply({ message: "انتهت الجلسة." }, 401);
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await targetId(context);
    if (id === null || id === session.userId) return invalid();
    let input: unknown;
    try { input = await readJsonBody<unknown>(request, FORM_BODY_LIMIT_BYTES); }
    catch (error) { const bounded = bodyErrorResponse(error); return bounded ? reply({ message: "طلب غير صالح." }, bounded.status) : invalid(); }
    if (!isPlainCapabilityRecord(input) || Object.keys(input).some(k => !["revision", "granted", "reason"].includes(k))) return invalid();
    const { revision, granted, reason } = input;
    if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
        typeof granted !== "boolean" || typeof reason !== "string" || !reason.trim() || reason.trim().length > 240) return invalid();
    await ensureSchema();
    if (usesSharedLocalDatabaseConnection()) return unavailable();
    return await withTransaction(getPool(), async client => {
      const { rows } = await client.query<FullBackupGrantRow>(
        FULL_BACKUP_GRANT_SELECT + " WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE", [[session.userId, id]],
      );
      const fresh = await evaluateOwnerAuthorityForSession(session, client);
      if (!fresh.isVerifiedOwner || fresh.boundOwnerUserId !== session.userId ||
          fresh.authorizationFingerprint !== owner.authorizationFingerprint) return denied();
      const row = rows.find(r => r.id === id);
      if (!row || !row.is_active || !isRole(row.role)) return reply({ message: "الحساب غير متاح." }, 409);
      const role = row.role;
      if (fullBackupGrantRevision(row) !== revision) return reply({ message: "تغيّر الحساب؛ أعد تحميل الصلاحية." }, 409);
      const before = fullBackupGrantMatches(row, fresh);
      if ((granted && before) || (!granted && row.full_backup_download_grant === null)) {
        return reply({ staffId: id, granted: before, revision });
      }
      const next = granted ? makeFullBackupGrant(row, fresh) : null;
      const { rows: [written] } = await client.query<FullBackupGrantRow>(
        "UPDATE users SET full_backup_download_grant=$2::jsonb WHERE id=$1 AND is_active RETURNING id, role, is_active, password_hash, full_backup_download_grant",
        [id, next ? JSON.stringify(next) : null],
      );
      if (!written) throw new Error("backup grant write failed");
      const outcome = await auditStaffPermissionWrite(client, id, async () => {
        await insertAuditRow(client, {
          action: "user.full-backup-permission.update", entity: "user", entityId: id,
          actor: session.username, actorRole: session.role,
          details: { targetRole: role, reason: reason.trim(), changes: { [FULL_BACKUP_GRANT_KEY]: granted } },
        });
      }, !granted ? async () => {
        const again = await evaluateOwnerAuthorityForSession(session, client);
        return again.isVerifiedOwner && again.boundOwnerUserId === session.userId &&
          again.authorizationFingerprint === owner.authorizationFingerprint
          ? { targetRole: role, actorId: session.userId, role: session.role, keys: [FULL_BACKUP_GRANT_KEY], reason: reason.trim() } : null;
      } : undefined);
      return reply({ staffId: id, granted, revision: fullBackupGrantRevision(written), auditPending: outcome === "pending" });
    });
  } catch { return unavailable(); }
}
