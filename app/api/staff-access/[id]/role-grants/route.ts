import { NextResponse } from "next/server";
import { ensureSchema, getPool, insertAuditRow, usesSharedLocalDatabaseConnection } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";
import { isPlainCapabilityRecord } from "@/lib/staff-permission-envelope";
import {
  applyStaffRoleGrantPatch,
  isManagedStaffRole,
  parseStaffRoleGrantPatch,
  staffRolePermissionsView,
  type StaffRoleAuthorityRow,
} from "@/lib/staff-role-permissions-revision";
import { auditStaffPermissionWrite } from "@/lib/staff-revocation-delivery";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200, extraHeaders?: Record<string, string>) =>
  NextResponse.json(body, { status, headers: extraHeaders ? { ...headers, ...extraHeaders } : headers });
const unauthenticated = () => reply({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
const denied = () => reply({ message: "إدارة هذه الصلاحيات للمالك الموثّق فقط." }, 403);
const invalid = () => reply({ message: "تحقّق من الحساب والصلاحيات وسبب التغيير." }, 400);
const unsupported = () => reply({ message: "لا يمكن إدارة الصلاحيات لهذا الحساب من هذا المسار." }, 409);
const unavailable = () => reply({ message: "تعذّر التحقق من الصلاحيات أو حفظها الآن." }, 503);
const SELECT = "SELECT id, role, is_active, permissions FROM users";

type Params = { params: Promise<{ id: string }> };

async function staffId(context: Params) {
  const { id } = await context.params;
  return /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 2147483647 ? Number(id) : null;
}

export async function GET(request: Request, context: Params) {
  try {
    const session = await requireSession();
    if (!session) return unauthenticated();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId) return denied();
    const id = await staffId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();
    await ensureSchema();
    const { rows: [row] } = await getPool().query<StaffRoleAuthorityRow>(`${SELECT} WHERE id=$1`, [id]);
    const view = row ? staffRolePermissionsView(row) : null;
    if (!view || !row || !isManagedStaffRole(row.role)) return unsupported();

    if (new URL(request.url).searchParams.get("view") === "audit") {
      const { rows: history } = await getPool().query<{
        id: string;
        actor: string;
        created_at: Date;
        changes: unknown;
        reason: unknown;
      }>(
        `SELECT id::text, actor, created_at, details->'changes' AS changes, details->'reason' AS reason
           FROM audit_log
          WHERE action IN ('user.role-permissions.update', 'user.finance-permissions.update')
            AND entity = 'user'
            AND entity_id = $1
            AND jsonb_typeof(details->'changes') = 'object'
          ORDER BY id DESC LIMIT 20`,
        [String(id)],
      );
      const FINANCE_AUDIT_KEYS = new Set([
        "operateShift", "collectPayments", "createExpenses", "viewPatientLedger",
        "viewReports", "viewSuppliers", "viewCommissions", "viewReconciliation",
      ]);
      return reply({
        staffId: id,
        role: row.role,
        audit: history.flatMap((entry) => {
          let changes = parseStaffRoleGrantPatch(row.role as Parameters<typeof parseStaffRoleGrantPatch>[0], entry.changes);
          if (!changes && (row.role === "cashier" || row.role === "accountant") && isPlainCapabilityRecord(entry.changes)) {
            const finEntries = Object.entries(entry.changes).filter(
              ([k, v]) => FINANCE_AUDIT_KEYS.has(k) && typeof v === "boolean",
            );
            if (finEntries.length > 0) {
              changes = Object.fromEntries(finEntries) as Record<string, boolean>;
            }
          }
          const reason = typeof entry.reason === "string" && entry.reason.trim().length <= 240
            ? entry.reason.trim() || null : null;
          return changes ? [{ id: entry.id, actor: entry.actor, createdAt: entry.created_at, changes, reason }] : [];
        }),
      });
    }
    return reply({ staff: { id, ...view } });
  } catch {
    return unavailable();
  }
}

export async function PATCH(request: Request, context: Params) {
  try {
    const session = await requireSession();
    if (!session) return unauthenticated();
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) return denied();
    const id = await staffId(context);
    if (id === null) return invalid();
    if (id === session.userId) return denied();

    let input: unknown;
    try {
      input = await readJsonBody<unknown>(request, FORM_BODY_LIMIT_BYTES);
    } catch (error) {
      const bounded = bodyErrorResponse(error);
      return bounded ? reply({ message: "صيغة الطلب غير صالحة." }, bounded.status) : invalid();
    }
    if (!isPlainCapabilityRecord(input) || Object.keys(input).some((key) => !["revision", "grants", "reason"].includes(key))) {
      return invalid();
    }
    const { revision, grants, reason } = input;
    if (
      typeof revision !== "string" ||
      !/^[a-f0-9]{64}$/.test(revision) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.trim().length > 240
    ) {
      return invalid();
    }

    await ensureSchema();
    if (usesSharedLocalDatabaseConnection()) return unavailable();

    return await withTransaction(getPool(), async (client) => {
      const { rows } = await client.query<StaffRoleAuthorityRow>(
        `${SELECT} WHERE id=ANY($1::int[]) ORDER BY id FOR UPDATE`,
        [[session.userId, id]],
      );
      const freshOwner = await evaluateOwnerAuthorityForSession(session, client);
      if (
        !freshOwner.isVerifiedOwner ||
        freshOwner.boundOwnerUserId !== session.userId ||
        freshOwner.authorizationFingerprint !== owner.authorizationFingerprint
      ) {
        return denied();
      }
      if (freshOwner.boundOwnerUserId === id) return denied();

      const target = rows.find((row) => row.id === id);
      if (!target || !isManagedStaffRole(target.role)) return unsupported();
      const result = applyStaffRoleGrantPatch(target, revision, grants);
      if (result.kind === "unsupported") return unsupported();
      if (result.kind === "invalid") return invalid();
      if (result.kind === "missing_prerequisites") {
        return reply(
          {
            message: "توجد صلاحيات مطلوبة غير مفعّلة. فعّل المتطلب المسبق صراحةً قبل الحفظ.",
            missingPrerequisites: result.missingPrerequisites,
          },
          400,
        );
      }
      if (result.kind === "conflict") {
        return reply({ message: "تغيّرت الصلاحيات بعد فتحها. حمّلها من جديد قبل الحفظ." }, 409);
      }
      if (result.kind === "unchanged") return reply({ staff: { id, ...result.view } });

      const written = await client.query(
        `UPDATE users SET permissions=$2 WHERE id=$1 AND role=$3 AND is_active
           AND permissions IS NOT DISTINCT FROM $4 RETURNING id`,
        [id, result.saved, target.role, target.permissions],
      );
      if (written.rows.length !== 1) throw new Error("Role permission write was not applied");

      const pureRevocation = result.granted.length === 0 && result.revoked.length > 0;
      const auditOutcome = await auditStaffPermissionWrite(
        client,
        id,
        async () => {
          await insertAuditRow(client, {
            action: "user.role-permissions.update",
            entity: "user",
            entityId: id,
            actor: session.username,
            actorRole: session.role,
            details: {
              targetRole: target.role,
              reason: reason.trim(),
              changes: Object.fromEntries(result.modified.map((key) => [key, result.view.grants[key]])),
            },
          });
        },
        pureRevocation
          ? async () => {
              const verifiedNow = await evaluateOwnerAuthorityForSession(session, client);
              if (
                !verifiedNow.isVerifiedOwner ||
                verifiedNow.boundOwnerUserId !== session.userId ||
                verifiedNow.authorizationFingerprint !== owner.authorizationFingerprint ||
                !rows.some((row) => row.id === session.userId && row.is_active === true)
              ) {
                return null;
              }
              return {
                targetRole: result.role,
                actorId: session.userId,
                role: session.role,
                keys: result.revoked,
                reason: reason.trim(),
              };
            }
          : undefined,
      );

      if (auditOutcome === "pending") {
        return reply(
          { staff: { id, ...result.view }, auditPending: true },
          200,
          { "X-Staff-Permission-Audit": "pending" },
        );
      }
      return reply({ staff: { id, ...result.view } });
    });
  } catch {
    return unavailable();
  }
}
