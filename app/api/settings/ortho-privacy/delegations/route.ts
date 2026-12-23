import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createOrthoDelegationDb, logOrthoPrivacyAudit } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { isOrthoPermissionKey, type OrthoPermissionKey } from "@/lib/orthocore/orthoPermissions";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "إنشاء تفويضات خصوصية التقويم محصور بالمالك الموثّق فقط." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: {
    delegateUserId?: string;
    allowedPermissionKeys?: string[];
    allowedBranches?: string[];
    allowedDoctors?: string[];
    allowedCases?: string[];
    expiresAt?: string | null;
    reason?: string;
  };
  try {
    body = await readJsonBody<typeof body>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const delegateUserId = (body.delegateUserId || "").trim();
  const keys = (body.allowedPermissionKeys || []).filter((k): k is OrthoPermissionKey => isOrthoPermissionKey(k));
  const reason = (body.reason || "").trim();

  if (!delegateUserId || keys.length === 0 || reason.length < 3) {
    return NextResponse.json(
      { message: "المستخدم المفوَّض ومفاتيح الصلاحية وسبب التفويض مطلوبة." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const created = await createOrthoDelegationDb({
    delegateUserId,
    allowedPermissionKeys: keys,
    allowedBranches: Array.isArray(body.allowedBranches)
      ? body.allowedBranches.map((v) => String(v).trim()).filter(Boolean)
      : [],
    allowedDoctors: Array.isArray(body.allowedDoctors)
      ? body.allowedDoctors.map((v) => String(v).trim()).filter(Boolean)
      : [],
    allowedCases: Array.isArray(body.allowedCases)
      ? body.allowedCases.map((v) => String(v).trim()).filter(Boolean)
      : [],
    expiresAt: body.expiresAt ?? null,
    reason,
    session,
  });

  if (!created.ok) {
    if (created.status === 403) {
      await logOrthoPrivacyAudit({
        actorId: String(session.userId),
        actorName: session.username,
        actorRole: session.role,
        action: "DENIED_ACCESS",
        subjectType: "user",
        subjectKey: delegateUserId,
        reason,
        details: created.message,
      });
    }
    return NextResponse.json({ message: created.message }, { status: created.status, headers: NO_STORE_HEADERS });
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "DELEGATE",
    subjectType: "user",
    subjectKey: delegateUserId,
    reason,
    details: `Delegated ${keys.length} permission keys`,
  });

  await recordAudit({
    action: "ortho.privacy.update",
    entity: "ortho_permission_delegation",
    entityId: created.id,
    details: { operation: "delegation_create", delegateUserId, count: keys.length, reason },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({ ok: true, id: created.id }, { status: 201, headers: NO_STORE_HEADERS });
}
