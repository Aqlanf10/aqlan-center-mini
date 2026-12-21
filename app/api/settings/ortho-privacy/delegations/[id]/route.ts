import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { logOrthoPrivacyAudit, revokeOrthoDelegationDb } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "إلغاء تفويضات خصوصية التقويم محصور بالمالك الموثّق فقط." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const res = await revokeOrthoDelegationDb(id, session);
  if (!res.ok) {
    if (res.status === 403) {
      await logOrthoPrivacyAudit({
        actorId: String(session.userId),
        actorName: session.username,
        actorRole: session.role,
        action: "DENIED_ACCESS",
        details: `Denied revoke delegation ${id}: ${res.message}`,
      });
    }
    return NextResponse.json({ message: res.message }, { status: res.status, headers: NO_STORE_HEADERS });
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "REVOKE_DELEGATION",
    details: `Revoked delegation ${id}`,
  });

  await recordAudit({
    action: "ortho.privacy.update",
    entity: "ortho_permission_delegation",
    entityId: id,
    details: { operation: "delegation_revoke" },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
}
