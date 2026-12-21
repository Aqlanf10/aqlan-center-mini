import { NextResponse } from "next/server";
import { listUsers } from "@/lib/db";
import {
  listActiveOrthoDelegations,
  listAllOrthoRules,
  listOrthoPrivacyAuditLogs,
  listOwnerUserIds,
  resolveSessionOrthoPermissions,
} from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import {
  ORTHO_FIELD_PERMISSION_MATRIX,
  ORTHO_PERMISSION_CATALOG,
  ORTHO_SCOPE_TYPES,
  OWNER_ONLY_PERMISSIONS,
} from "@/lib/orthocore/orthoPermissions";
import type { UserRole } from "@/lib/orthocore/types";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

function toOrthoRole(role: string): UserRole {
  if (role === "admin") return "admin";
  if (role === "doctor") return "doctor";
  if (role === "assistant") return "assistant";
  return "reception";
}

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!["admin", "doctor"].includes(session.role)) {
    return NextResponse.json(
      { message: "إدارة خصوصية التقويم للمالك الموثّق أو المفوَّضين رسميًا فقط." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const resolved = await resolveSessionOrthoPermissions(session);
  if (!resolved.canManagePrivacy) {
    return NextResponse.json(
      { message: "إدارة خصوصية التقويم للمالك الموثّق أو المفوَّضين رسميًا فقط." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const [rules, delegations, auditLogs, users, ownerIds] = await Promise.all([
    listAllOrthoRules(300),
    listActiveOrthoDelegations(),
    listOrthoPrivacyAuditLogs(120),
    listUsers().catch(() => []),
    listOwnerUserIds(session),
  ]);

  const staff = users.map((u) => ({
    id: String(u.id),
    username: u.username,
    full_name_ar: u.displayName || u.username,
    full_name_en: u.displayName || u.username,
    role: toOrthoRole(u.role),
    is_owner: ownerIds.has(u.id),
    title_ar: ownerIds.has(u.id) ? "المالك الموثّق (Owner)" : u.role === "admin" ? "مدير (Manager)" : u.role,
    title_en: ownerIds.has(u.id) ? "Verified Owner" : u.role === "admin" ? "Manager" : u.role,
  }));

  return NextResponse.json(
    {
      isOwner: resolved.isOwner,
      actorIsOwner: resolved.isOwner,
      rules,
      delegations,
      auditLogs,
      staff,
      catalog: ORTHO_PERMISSION_CATALOG,
      scopeTypes: ORTHO_SCOPE_TYPES,
      fieldMatrixCatalog: ORTHO_FIELD_PERMISSION_MATRIX,
      ownerOnlyKeys: Array.from(OWNER_ONLY_PERMISSIONS),
    },
    { headers: NO_STORE_HEADERS },
  );
}
