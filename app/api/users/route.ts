import { guardLegacyAccountWrite } from "@/lib/staff-access-store";
import { refuseStaffAccess, StaffAccessError } from "@/lib/staff-access-error";
import { invalidLegacyAccessFields } from "@/lib/staff-access-legacy-input";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createStaffUser, findUserByUsername, insertAuditRow, listUsers, recordAudit } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { isAdmin, isRole } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig,
} from "@/lib/owner-proof-runtime";
import type { DoctorPermissions, DoctorCommissionConfig } from "@/lib/doctor-permissions";
import { validateDoctorCommissionConfigInput } from "@/lib/doctor-permissions";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
const forbidden = () =>
  NextResponse.json({ message: "إدارة المستخدمين للمدير وحده." }, { status: 403 });

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  const ownerAuth = await evaluateOwnerAuthorityForSession(session);
  if (!isAdmin(session.role) && !ownerAuth.isVerifiedOwner) return forbidden();
  try {
    const users = await listUsers();
    if (ownerAuth.boundOwnerUserId === null) {
      return NextResponse.json(users);
    }
    return NextResponse.json(
      users.map((entry) =>
        entry.id === ownerAuth.boundOwnerUserId
          ? { ...entry, isBoundOwner: true }
          : entry,
      ),
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المستخدمين." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  const ownerAuth = await evaluateOwnerAuthorityForSession(session);
  if (!isAdmin(session.role) && !ownerAuth.isVerifiedOwner) return forbidden();

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  if (invalidLegacyAccessFields(source)) {
    return NextResponse.json({ message: "استخدم لوحة صلاحيات الموظفين لتعديل التفويض." }, { status: 400 });
  }


  const rawPermissions =
    source.permissions && typeof source.permissions === "object"
      ? (source.permissions as Record<string, unknown>)
      : null;
  const requestsMistakenInvoiceGrant = rawPermissions?.canCancelMistakenInvoices === true;

  if (
    (source.role === "admin" || requestsMistakenInvoiceGrant) &&
    resolveOwnerProofConfig().kind !== "unconfigured" &&
    ownerAuth.proofState === "unreachable"
  ) {
    return NextResponse.json(
      {
        message:
          "خدمة إثبات هوية المالك غير متاحة حاليًا — تُحجب صلاحيات المالك الحصرية وحسابات الإدارة لحين عودة الخدمة.",
      },
      { status: 503 },
    );
  }

  if (source.role === "admin" && !ownerAuth.isVerifiedOwner) {
    await recordAudit({
      action: "user.protected_owner.denied",
      entity: "user",
      entityId: session.userId,
      entityLabel: session.username,
      details: { المحاولة: "إنشاء حساب مدير دون هوية المالك المرتبط" },
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});
    return NextResponse.json(
      { message: "إنشاء حساب مدير صلاحية حصرية للمالك المرتبط." },
      { status: 403 },
    );
  }

  if (requestsMistakenInvoiceGrant && !ownerAuth.isVerifiedOwner) {
    await recordAudit({
      action: "user.protected_owner.denied",
      entity: "user",
      entityId: session.userId,
      entityLabel: session.username,
      details: { المحاولة: "منح إذن إلغاء فاتورة صادرة بالخطأ عند إنشاء مستخدم" },
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});
    return NextResponse.json(
      { message: "منح أو سحب إذن «إلغاء فاتورة صادرة بالخطأ» صلاحية حصرية للمالك المرتبط." },
      { status: 403 },
    );
  }

  const username = typeof source.username === "string" ? source.username.trim() : "";
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return NextResponse.json(
      { message: "اسم الدخول بالإنجليزية والأرقام فقط، من 3 إلى 32 حرفًا." },
      { status: 400 },
    );
  }
  const displayName = typeof source.displayName === "string" ? source.displayName.trim() : "";
  if (!displayName || displayName.length > 80) {
    return NextResponse.json({ message: "اكتب الاسم الظاهر." }, { status: 400 });
  }
  const password = typeof source.password === "string" ? source.password : "";
  if (password.length < 8) {
    return NextResponse.json({ message: "كلمة المرور يجب ألا تقل عن 8 أحرف." }, { status: 400 });
  }
  if (!isRole(source.role)) {
    return NextResponse.json({ message: "اختر الدور." }, { status: 400 });
  }

  const specialty = typeof source.specialty === "string" ? source.specialty.trim() : undefined;
  const branch = typeof source.branch === "string" ? source.branch.trim() : undefined;
  const permissions = rawPermissions ? (rawPermissions as unknown as DoctorPermissions) : undefined;

  let commissionConfig: DoctorCommissionConfig | undefined;
  if (source.commissionConfig !== undefined && source.commissionConfig !== null) {
    const checked = validateDoctorCommissionConfigInput(source.commissionConfig);
    if (!checked.ok) return NextResponse.json({ message: checked.message }, { status: 400 });
    commissionConfig = checked.value;
  }

  try {
    if (await findUserByUsername(username)) {
      return NextResponse.json({ message: "اسم الدخول مستخدم بالفعل." }, { status: 409 });
    }
    const created = await createStaffUser(
      {
        username,
        displayName,
        role: source.role,
        passwordHash: await hashPassword(password),
        specialty,
        branch,
        permissions,
        commissionConfig,
      },
      { actor: session.username, actorRole: session.role, reason: "إنشاء مستخدم" },
      client => guardLegacyAccountWrite(client, session, null, "create", { role: String(source.role), permissions }),
      async (client, account) => {
        await insertAuditRow(client, {
          action: "user.create",
          entity: "user",
          entityId: account.id,
          entityLabel: account.username,
          details: {
            الدور: account.role,
            الاسم: account.displayName,
            ...(specialty ? { التخصص: specialty } : {}),
            ...(permissions ? { الصلاحيات: "مخصّصة" } : {}),
            ...(requestsMistakenInvoiceGrant ? { إلغاء_فاتورة_بالخطأ: true } : {}),
            ...(commissionConfig ? { العمولة: "مخصّصة" } : {}),
          },
          actor: session.username,
          actorRole: session.role,
        });
        const requireOwner = ownerAuth.isVerifiedOwner || resolveOwnerProofConfig().kind !== "unconfigured";
        const final = requireOwner ? await evaluateOwnerAuthorityForSession(session, client) : null;
        if (session.expiresAt <= Date.now()) refuseStaffAccess("session-expired");
        if (final) {
          if (!final.isVerifiedOwner || final.boundOwnerUserId !== session.userId) refuseStaffAccess("owner-unverified");
          if (!ownerAuth.authorizationFingerprint || final.authorizationFingerprint !== ownerAuth.authorizationFingerprint ||
              final.bindingGeneration !== ownerAuth.bindingGeneration) refuseStaffAccess("stale-revision");
        }
      },
    );
    return NextResponse.json(
      {
        id: created.id,
        username: created.username,
        displayName: created.displayName,
        role: created.role,
        isActive: created.isActive,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof StaffAccessError) return NextResponse.json({ message: error.message, code: error.code }, { status: error.status });
    return NextResponse.json({ message: "تعذّر إنشاء المستخدم." }, { status: 500 });
  }
}
