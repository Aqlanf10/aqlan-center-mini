import { NextResponse } from "next/server";
import { getPatient } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { canAccessPatient } from "@/lib/patient-access";
import {
  getPatientPortalAccountSummary,
  getPortalPolicyConfigurationSummary,
  getPortalStaffAccess,
  issuePortalActivation,
  issuePortalPasswordReset,
  setPortalAccountStatusByStaff,
  type PortalDeliveryChannel,
} from "@/lib/portal-security";
import { readPortalSettings } from "@/lib/portal-settings";
import { isPlausibleHost, normalizeOrigin, trustedOriginsFromEnv } from "@/lib/origin-policy";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

function resolvePublicBaseOrigin(request: Request): string | null {
  for (const candidate of [
    process.env.APP_ORIGIN,
    process.env.PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
  ]) {
    const normalized = normalizeOrigin(candidate);
    if (normalized) return normalized;
  }

  const trustedOrigins = trustedOriginsFromEnv(process.env);
  if (trustedOrigins.length > 0) {
    const first = trustedOrigins[0];
    if (first) return first;
  }

  const trustProxy = (process.env.TRUST_PROXY ?? "").trim().toLowerCase() === "true";
  if (trustProxy) {
    const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
    if ((proto === "https" || proto === "http") && host && isPlausibleHost(host)) {
      const normalized = normalizeOrigin(`${proto}://${host}`);
      if (normalized) return normalized;
    }
  }

  if (process.env.NODE_ENV === "production") {
    return null;
  }

  try {
    return new URL(request.url).origin;
  } catch {
    return null;
  }
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });
  }
  if (session.role !== "admin" && session.role !== "reception" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "إدارة بوابة المريض مخصّصة للإدارة والاستقبال والأطباء." },
      { status: 403 },
    );
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canViewPatients"))) {
    return staffRolePermissionDenied(session.role, "canViewPatients");
  }
  const { id } = await context.params;
  const patientId = Number(id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "معرّف المريض غير صالح." }, { status: 400 });
  }
  if (!(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك بالاطلاع على هذا المريض." }, { status: 403 });
  }

  const patient = await getPatient(patientId);
  if (!patient) {
    return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404 });
  }

  const [account, access, settings] = await Promise.all([
    getPatientPortalAccountSummary(patientId),
    getPortalStaffAccess(session.userId, session),
    readPortalSettings(),
  ]);

  return NextResponse.json({
    account,
    policyConfig: getPortalPolicyConfigurationSummary(settings),
    permissions: {
      isOwner: Boolean(access?.isOwner),
      canConfigurePortalSettings: Boolean(access?.canConfigurePortalSettings),
      canManagePortal: Boolean(access?.canManagePortal),
      canIssueActivation: Boolean(access?.canIssueActivation),
      canIssueReset: Boolean(access?.canIssueReset),
      canChangeRecoveryPhone: Boolean(access?.canChangeRecoveryPhone),
      canPreviewPortal: Boolean(access?.canPreviewPortal),
      canManagePortalAnnouncements: Boolean(access?.canManagePortalAnnouncements),
    },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });
  }
  if (session.role !== "admin" && session.role !== "reception" && session.role !== "doctor") {
    return NextResponse.json(
      { message: "إدارة بوابة المريض مخصّصة للإدارة والاستقبال والأطباء المخوّلين." },
      { status: 403 },
    );
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canEditPatient"))) {
    return staffRolePermissionDenied(session.role, "canEditPatient");
  }
  const staffAccess = await getPortalStaffAccess(session.userId, session);
  if (!staffAccess || !staffAccess.isActive) {
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });
  }
  if (
    !staffAccess.canManagePortal &&
    !staffAccess.canIssueActivation &&
    !staffAccess.canIssueReset
  ) {
    return NextResponse.json(
      { message: "غير مصرّح لك بإدارة حسابات بوابة المرضى." },
      { status: 403 },
    );
  }
  const { id } = await context.params;
  const patientId = Number(id);
  if (!Number.isInteger(patientId) || patientId <= 0) {
    return NextResponse.json({ message: "معرّف المريض غير صالح." }, { status: 400 });
  }

  const staffLimit = await consumeSecurityLimit({
    scope: "portal-staff-manage",
    identifier: `${session.userId}:${patientId}`,
    maximum: 15,
    windowMinutes: 15,
    headers: request.headers,
    failClosed: true,
  });
  if (!staffLimit.allowed) {
    return NextResponse.json(
      { message: "عمليات متقاربة جدًا على بوابة هذا المريض. انتظر قليلًا ثم أعد المحاولة." },
      { status: 429, headers: { "Retry-After": String(Math.max(1, staffLimit.retryAfterSeconds)) } },
    );
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const payload = (body ?? {}) as Record<string, unknown>;
  const action = typeof payload.action === "string" ? payload.action : "";
  const baseOrigin = resolvePublicBaseOrigin(request);
  const needsPublicOrigin =
    action === "activate" || action === "send_reset" || action === "in_person_reset";
  if (needsPublicOrigin && !baseOrigin) {
    return NextResponse.json(
      {
        code: "public_origin_unconfigured",
        message: "لم يُضبط الأصل العام الموثوق (`APP_ORIGIN`) في بيئة الإنتاج — تعذّر إنشاء رابط بوابة آمن.",
      },
      { status: 503 },
    );
  }

  try {
    if (action === "activate") {
      const channel = (payload.deliveryChannel as PortalDeliveryChannel) ?? "whatsapp";
      const result = await issuePortalActivation({
        actorSession: session,
        patientId,
        loginName: typeof payload.loginName === "string" ? payload.loginName : "",
        deliveryChannel: channel,
        verificationNote:
          typeof payload.verificationNote === "string" ? payload.verificationNote : null,
        baseOrigin: baseOrigin!,
      });
      const account = result.ok ? await getPatientPortalAccountSummary(patientId) : undefined;
      return NextResponse.json(
        { ...result, ...(account ? { account } : {}) },
        { status: result.status },
      );
    }

    if (action === "send_reset") {
      const channel = payload.deliveryChannel === "sms" ? "sms" : "whatsapp";
      const result = await issuePortalPasswordReset({
        actorSession: session,
        patientId,
        deliveryChannel: channel,
        verifiedPhone: typeof payload.verifiedPhone === "string" ? payload.verifiedPhone : null,
        verificationNote:
          typeof payload.verificationNote === "string" ? payload.verificationNote : null,
        baseOrigin: baseOrigin!,
      });
      const account = result.ok ? await getPatientPortalAccountSummary(patientId) : undefined;
      return NextResponse.json(
        { ...result, ...(account ? { account } : {}) },
        { status: result.status },
      );
    }

    if (action === "in_person_reset") {
      const postChannel: PortalDeliveryChannel =
        payload.deliveryChannel === "whatsapp" || payload.deliveryChannel === "sms"
          ? payload.deliveryChannel
          : "in_person";
      const result = await issuePortalPasswordReset({
        actorSession: session,
        patientId,
        deliveryChannel: postChannel,
        inPersonVerified: true,
        updatedPhone: typeof payload.updatedPhone === "string" ? payload.updatedPhone : null,
        verificationNote:
          typeof payload.verificationNote === "string" ? payload.verificationNote : null,
        baseOrigin: baseOrigin!,
      });
      const account = result.ok ? await getPatientPortalAccountSummary(patientId) : undefined;
      return NextResponse.json(
        { ...result, ...(account ? { account } : {}) },
        { status: result.status },
      );
    }

    if (
      action === "disable" ||
      action === "enable" ||
      action === "revoke_sessions" ||
      action === "unlock"
    ) {
      const result = await setPortalAccountStatusByStaff({
        actorSession: session,
        patientId,
        action,
        reason: typeof payload.reason === "string" ? payload.reason : null,
      });
      if (!result.ok) {
        return NextResponse.json({ message: result.message }, { status: result.status });
      }
      const account = await getPatientPortalAccountSummary(patientId);
      return NextResponse.json({ ok: true, message: result.message, account });
    }

    return NextResponse.json({ message: "نوع العملية غير معروف." }, { status: 400 });
  } catch {
    return NextResponse.json(
      { message: "تعذّر تنفيذ العملية على حساب البوابة." },
      { status: 500 },
    );
  }
}
