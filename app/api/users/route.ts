import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { createStaffUser, findUserByUsername, listUsers, recordAudit } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { hasWorkspaceLimits } from "@/lib/ortho-workspace-limits";
import { isAdmin, isRole } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig,
} from "@/lib/owner-proof-runtime";
import type { DoctorPermissions, DoctorCommissionConfig } from "@/lib/doctor-permissions";
import { DEFAULT_DOCTOR_PERMISSIONS, validateDoctorCommissionConfigInput } from "@/lib/doctor-permissions";
import { RECEPTION_CENTRAL_ONLY_KEYS } from "@/lib/reception-permissions-catalog";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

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
  if (session.role === "admin" && !ownerAuth.isVerifiedOwner && !(await hasLiveStaffRolePermission(session, "canManageUsers"))) {
    return staffRolePermissionDenied(session.role, "canManageUsers");
  }
  try {
    const users = await listUsers();
    const headers = { "Cache-Control": "private, no-store" };
    if (ownerAuth.boundOwnerUserId === null) {
      return NextResponse.json(users, { headers });
    }
    return NextResponse.json(
      users.map((entry) =>
        entry.id === ownerAuth.boundOwnerUserId
          ? { ...entry, isBoundOwner: true }
          : entry,
      ),
      { headers },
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
  if (session.role === "admin" && !ownerAuth.isVerifiedOwner && !(await hasLiveStaffRolePermission(session, "canManageUsers"))) {
    return staffRolePermissionDenied(session.role, "canManageUsers");
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  const rawPermissions =
    source.permissions && typeof source.permissions === "object" && !Array.isArray(source.permissions)
      ? ({ ...(source.permissions as Record<string, unknown>) })
      : null;
  if (hasWorkspaceLimits(rawPermissions)) {
    return NextResponse.json({ message: "تُضبط قيود التقويم بعد إنشاء حساب الطبيب من لوحة المالك." }, { status: 409 });
  }
  const requestsMistakenInvoiceGrant = rawPermissions?.canCancelMistakenInvoices === true;
  if (rawPermissions && Object.hasOwn(rawPermissions, "financeAccess")) {
    return NextResponse.json(
      { message: "أنشئ الحساب أولًا، ثم اضبط الأذونات المالية من لوحة صلاحيات الموظفين." },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
  }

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
  // A new account never receives this grant during account creation.
  if (rawPermissions?.canEditPatientName === true) return NextResponse.json(
    { message: "أنشئ الحساب أولًا ثم امنح إذن اسم المريض من لوحة المالك." }, { status: 400 });
  if (rawPermissions) {
    delete rawPermissions.canEditPatientName;
    if (source.role === "admin" && Object.keys(rawPermissions).length > 0) {
      return NextResponse.json(
        { message: "تُدار صلاحيات حسابات الإدارة من لوحة صلاحيات الموظفين بعد إنشاء الحساب." },
        { status: 403 },
      );
    }
    for (const centralKey of RECEPTION_CENTRAL_ONLY_KEYS) {
      // The reception catalog contains shared patient, plan and upload keys.
      // For doctors, keep only the overlapping keys actually defined by the
      // doctor's existing contract; the doctor-specific owner gate below
      // still controls additional sensitive grants.
      if (source.role === "doctor" && Object.hasOwn(DEFAULT_DOCTOR_PERMISSIONS, centralKey)) continue;
      if (rawPermissions[centralKey] === true) {
        return NextResponse.json(
          { message: "تُدار صلاحيات الاستقبال التفصيلية من لوحة صلاحيات الموظفين للمالك فقط." },
          { status: 403 },
        );
      }
      delete rawPermissions[centralKey];
    }
    if (source.role === "doctor" && !ownerAuth.isVerifiedOwner) {
      const defaultDocPerms = DEFAULT_DOCTOR_PERMISSIONS as unknown as Record<string, unknown>;
      for (const [key, val] of Object.entries(rawPermissions)) {
        if (val === true && defaultDocPerms[key] === false) {
          return NextResponse.json(
            { message: "منح الصلاحيات الإضافية الحساسة للطبيب محصور بالمالك المعتمد." },
            { status: 403 },
          );
        }
      }
    }
  }
  const permissions =
    rawPermissions && Object.keys(rawPermissions).length > 0
      ? (rawPermissions as unknown as DoctorPermissions)
      : undefined;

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
    );
    await recordAudit({
      action: "user.create",
      entity: "user",
      entityId: created.id,
      entityLabel: created.username,
      details: {
        الدور: created.role,
        الاسم: created.displayName,
        ...(specialty ? { التخصص: specialty } : {}),
        ...(permissions ? { الصلاحيات: "مخصّصة" } : {}),
        ...(requestsMistakenInvoiceGrant ? { إلغاء_فاتورة_بالخطأ: true } : {}),
        ...(commissionConfig ? { العمولة: "مخصّصة" } : {}),
      },
      actor: session.username,
      actorRole: session.role,
    });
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
  } catch {
    return NextResponse.json({ message: "تعذّر إنشاء المستخدم." }, { status: 500 });
  }
}
