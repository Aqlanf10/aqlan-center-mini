import { NextResponse } from "next/server";
import { getPool, insertAuditRow, usesSharedLocalDatabaseConnection } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";
import { applyFinanceEditorPatch, financeEditorView, type FinanceEditorRow } from "@/lib/finance-permissions-revision";
import { isPlainCapabilityRecord } from "@/lib/staff-permission-envelope";
import { auditStaffPermissionWrite } from "@/lib/staff-revocation-delivery";

export const dynamic = "force-dynamic";
const reply = (body: object, status = 200, extraHeaders?: Record<string, string>) =>
  NextResponse.json(body, {
    status,
    headers: extraHeaders ? { "Cache-Control": "private, no-store", ...extraHeaders } : { "Cache-Control": "private, no-store" },
  });
const expired = () => reply({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
const denied = () => reply({ message: "إدارة الأذونات المالية للمالك الموثّق فقط." }, 403);
const invalid = () => reply({ message: "تحقّق من الحساب والأذونات وسبب التغيير." }, 400);
const unsupported = () => reply({ message: "لا يمكن تحرير الأذونات المالية لهذا الحساب." }, 409);
const conflict = () => reply({ message: "تغيّرت أذونات الحساب. حدّثها وراجعها قبل الحفظ." }, 409);
const unavailable = () => reply({ message: "تعذّر التحقق من الأذونات المالية الآن." }, 503);
const select = "SELECT id, role, is_active, permissions FROM users";
type Context = { params: Promise<{ id: string }> };

async function staffId(context: Context) {
  const { id } = await context.params;
  return /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647 ? Number(id) : null;
}

export async function GET(_request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return expired();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await staffId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();
    const { rows: [target] } = await getPool().query<FinanceEditorRow>(`${select} WHERE id=$1`, [id]);
    const view = target?.id === id ? financeEditorView(target) : null;
    return view ? reply({ staff: { id, ...view } }) : unsupported();
  } catch {
    return unavailable();
  }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const session = await requireSession();
    if (!session) return expired();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await staffId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();

    let input: unknown;
    try {
      input = await readJsonBody<unknown>(request, FORM_BODY_LIMIT_BYTES);
    } catch (error) {
      return reply({ message: "صيغة الطلب غير صالحة." }, bodyErrorResponse(error)?.status ?? 400);
    }
    if (!isPlainCapabilityRecord(input) || Object.keys(input).some(key => !["revision", "grants", "reason"].includes(key))) return invalid();
    const { revision, grants, reason } = input;
    if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision) ||
      !isPlainCapabilityRecord(grants) || !Object.keys(grants).length ||
      typeof reason !== "string" || !reason.trim() || reason.trim().length > 240) return invalid();

    const pool = getPool();
    if (usesSharedLocalDatabaseConnection()) return unavailable();
    return await withTransaction(pool, async (client) => {
      // Both accounts must remain stable, including activation, role and credentials.
      const { rows } = await client.query<FinanceEditorRow>(
        `${select} WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`, [[session.userId, id]],
      );
      if (!rows.some(row => row.id === session.userId && row.is_active === true)) return denied();
      const current = await evaluateOwnerAuthorityForSession(session, client);
      if (!current.isVerifiedOwner || current.boundOwnerUserId !== session.userId ||
        current.authorizationFingerprint !== owner.authorizationFingerprint) return denied();
      const target = rows.find(row => row.id === id);
      if (!target) return unsupported();
      const result = applyFinanceEditorPatch(target, revision, grants);
      if (result.kind === "unsupported") return unsupported();
      if (result.kind === "conflict") return conflict();
      if (result.kind === "invalid") return invalid();
      if (result.kind === "unchanged") return reply({ staff: { id, ...result.view } });
      const written = await client.query<{ id: number }>(
        `UPDATE users SET permissions=$2 WHERE id=$1 AND role=$3 AND is_active
           AND permissions IS NOT DISTINCT FROM $4 RETURNING id`, [id, result.saved, target.role, target.permissions],
      );
      if (written.rows.length !== 1 || written.rows[0].id !== id) throw new Error("Finance permission write was not applied");
      const changeEntries = Object.entries(result.changes).filter(([, value]) => typeof value === "boolean") as [string, boolean][];
      const grantedKeys = changeEntries.filter(([, value]) => value === true).map(([key]) => key);
      const revokedKeys = changeEntries.filter(([, value]) => value === false).map(([key]) => key);
      const pureRevocation = grantedKeys.length === 0 && revokedKeys.length > 0;
      const auditOutcome = await auditStaffPermissionWrite(
        client,
        id,
        async () => {
          await insertAuditRow(client, {
            action: "user.finance-permissions.update", entity: "user", entityId: id,
            actor: session.username, actorRole: session.role,
            details: { targetRole: target.role, changes: result.changes, reason: reason.trim() },
          });
        },
        pureRevocation && (target.role === "cashier" || target.role === "accountant")
          ? async () => {
              const verifiedNow = await evaluateOwnerAuthorityForSession(session, client);
              if (
                !verifiedNow.isVerifiedOwner ||
                verifiedNow.boundOwnerUserId !== session.userId ||
                verifiedNow.authorizationFingerprint !== owner.authorizationFingerprint ||
                !rows.some(row => row.id === session.userId && row.is_active === true)
              ) {
                return null;
              }
              return {
                targetRole: target.role as "cashier" | "accountant",
                actorId: session.userId,
                role: session.role,
                keys: revokedKeys,
                reason: reason.trim(),
              };
            }
          : undefined,
      );
      if (auditOutcome === "pending") {
        return reply({ staff: { id, ...result.view }, auditPending: true }, 200, { "X-Staff-Permission-Audit": "pending" });
      }
      return reply({ staff: { id, ...result.view } });
    });
  } catch {
    return unavailable();
  }
}
