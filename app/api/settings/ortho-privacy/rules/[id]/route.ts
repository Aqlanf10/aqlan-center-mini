import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { bodyErrorResponse, readBoundedBody } from "@/lib/http-body";
import {
  logOrthoPrivacyAudit,
  resolveSessionOrthoPermissions,
  revokeOrthoPermissionRuleDb,
} from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!["admin", "doctor"].includes(session.role)) {
    return NextResponse.json(
      { message: "غير مصرّح بإلغاء قواعد الخصوصية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const resolved = await resolveSessionOrthoPermissions(session);
  if (!resolved.canManagePrivacy) {
    return NextResponse.json(
      { message: "غير مصرّح بإلغاء قواعد الخصوصية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let reason = "";
  try {
    const raw = await readBoundedBody(request, SETTINGS_BODY_LIMIT_BYTES);
    if (raw.length > 0) {
      const body = JSON.parse(raw.toString("utf8")) as { reason?: string };
      reason = (body.reason || "").trim();
    }
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    reason = "إلغاء القاعدة";
  }
  if (!reason) reason = "إلغاء القاعدة";

  const result = await revokeOrthoPermissionRuleDb(id, session);
  if (!result.ok) {
    if (result.status === 403) {
      await logOrthoPrivacyAudit({
        actorId: String(session.userId),
        actorName: session.username,
        actorRole: session.role,
        action: "DENIED_ACCESS",
        reason,
        details: `Denied revoke rule ${id}: ${result.message}`,
      });
    }
    return NextResponse.json({ message: result.message }, { status: result.status, headers: NO_STORE_HEADERS });
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "REVOKE",
    reason,
    details: `Revoked rule ${id}`,
  });

  await recordAudit({
    action: "ortho.privacy.update",
    entity: "ortho_permission_rule",
    entityId: id,
    details: { operation: "rule_revoke", reason },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
