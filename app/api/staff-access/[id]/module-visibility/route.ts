import { NextResponse } from "next/server";
import { ensureSchema, getPool, insertAuditRow, usesSharedLocalDatabaseConnection } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { FORM_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";
import { withTransaction } from "@/lib/transactions";
import { isPlainCapabilityRecord } from "@/lib/staff-permission-envelope";
import {
  applyModuleVisibilityPatch,
  moduleVisibilityView,
  parseModuleVisibilityPatch,
  type ModuleVisibilityAuthorityRow,
} from "@/lib/module-visibility-revision";
import { isRole } from "@/lib/roles";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers });
const unauthenticated = () => reply({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
const denied = () => reply({ message: "إدارة إظهار وإخفاء الوحدات للمالك الموثّق فقط." }, 403);
const invalid = () => reply({ message: "تحقّق من الحساب والوحدات وسبب التغيير." }, 400);
const unsupported = () => reply({ message: "لا يمكن إدارة إظهار الوحدات لهذا الحساب من هذا المسار." }, 409);
const unavailable = () => reply({ message: "تعذّر التحقق من إعدادات الوحدات أو حفظها الآن." }, 503);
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
    const { rows: [row] } = await getPool().query<ModuleVisibilityAuthorityRow>(`${SELECT} WHERE id=$1`, [id]);
    const view = row ? moduleVisibilityView(row) : null;
    if (!view || !row || !isRole(row.role)) return unsupported();

    if (new URL(request.url).searchParams.get("view") === "audit") {
      const { rows: history } = await getPool().query<{
        id: string;
        actor: string;
        created_at: Date;
        changes: unknown;
        before: unknown;
        after: unknown;
        reason: unknown;
        actor_display_name: unknown;
      }>(
        `SELECT id::text,
                actor,
                created_at,
                details->'changes' AS changes,
                details->'before' AS before,
                details->'after' AS after,
                details->'reason' AS reason,
                details->'actorDisplayName' AS actor_display_name
           FROM audit_log
          WHERE action = 'user.module-visibility.update'
            AND entity = 'user'
            AND entity_id = $1
            AND jsonb_typeof(details->'changes') = 'object'
          ORDER BY id DESC LIMIT 20`,
        [String(id)],
      );
      return reply({
        staffId: id,
        role: row.role,
        audit: history.flatMap((entry) => {
          const changes = parseModuleVisibilityPatch(entry.changes);
          if (!changes) return [];
          const before = parseModuleVisibilityPatch(entry.before) ?? undefined;
          const after = parseModuleVisibilityPatch(entry.after) ?? changes;
          const reason = typeof entry.reason === "string" && entry.reason.trim().length <= 240
            ? entry.reason.trim() || null
            : null;
          const actorDisplayName =
            typeof entry.actor_display_name === "string" && entry.actor_display_name.trim()
              ? entry.actor_display_name.trim()
              : null;
          return [
            {
              id: entry.id,
              actor: entry.actor,
              actorDisplayName,
              createdAt: entry.created_at,
              changes,
              before,
              after,
              reason,
            },
          ];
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
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId || !owner.authorizationFingerprint) {
      return denied();
    }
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
    if (
      !isPlainCapabilityRecord(input) ||
      Object.keys(input).some((key) => !["revision", "visibility", "reason"].includes(key))
    ) {
      return invalid();
    }
    const { revision, visibility, reason } = input;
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
      const { rows } = await client.query<ModuleVisibilityAuthorityRow>(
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
      if (!target || !isRole(target.role)) return unsupported();

      const result = applyModuleVisibilityPatch(target, revision, visibility);
      if (result.kind === "unsupported") return unsupported();
      if (result.kind === "invalid") return invalid();
      if (result.kind === "conflict") {
        return reply({ message: "تغيّرت إعدادات الحساب بعد فتحها. حمّلها من جديد قبل الحفظ." }, 409);
      }
      if (result.kind === "unchanged") return reply({ staff: { id, ...result.view } });

      const written = await client.query(
        `UPDATE users SET permissions=$2 WHERE id=$1 AND role=$3 AND is_active
           AND permissions IS NOT DISTINCT FROM $4 RETURNING id`,
        [id, result.saved, target.role, target.permissions],
      );
      if (written.rows.length !== 1) throw new Error("Module visibility write was not applied");

      await insertAuditRow(client, {
        action: "user.module-visibility.update",
        entity: "user",
        entityId: id,
        actor: session.username,
        actorRole: session.role,
        details: {
          targetRole: target.role,
          actorDisplayName: freshOwner.account?.displayName ?? session.username,
          reason: reason.trim(),
          changes: result.after,
          before: result.before,
          after: result.after,
        },
      });

      return reply({ staff: { id, ...result.view } });
    });
  } catch {
    return unavailable();
  }
}
