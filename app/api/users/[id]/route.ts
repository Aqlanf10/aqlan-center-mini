import { DoctorAuditUnavailable } from "@/lib/doctor-revocation-delivery";
import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { countActiveAdmins, linkUserDoctor, listUsers, readDoctorPermissionsPrecondition, readReceptionPermissionsPrecondition, recordAudit, updateUser } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { hasWorkspaceLimits, isolatedWorkspaceLimits } from "@/lib/ortho-workspace-limits";
import { isAdmin, isRole } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig,
} from "@/lib/owner-proof-runtime";
import type { DoctorPermissions, DoctorCommissionConfig } from "@/lib/doctor-permissions";
import { parseDoctorPermissions, validateDoctorCommissionConfigInput } from "@/lib/doctor-permissions";
import { RECEPTION_CENTRAL_ONLY_KEYS } from "@/lib/reception-permissions-catalog";
import { isIsolatedDoctorPermissionChange } from "@/lib/doctor-permission-audit";
import { doctorPermissionDraftDelta } from "@/lib/doctor-permissions-draft";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const ownerAuth = await evaluateOwnerAuthorityForSession(session);
  if (!isAdmin(session.role) && !ownerAuth.isVerifiedOwner) {
    return NextResponse.json({ message: "إدارة المستخدمين للمدير وحده." }, { status: 403 });
  }
  if (
    session.role === "admin" &&
    !ownerAuth.isVerifiedOwner &&
    !(await hasLiveStaffRolePermission(session, "canManageUsers"))
  ) {
    return staffRolePermissionDenied(session.role, "canManageUsers");
  }

  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ message: "رقم المستخدم غير صالح." }, { status: 400 });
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

  if (resolveOwnerProofConfig().kind !== "unconfigured" && ownerAuth.proofState === "unreachable") {
    return NextResponse.json(
      {
        message:
          "خدمة إثبات هوية المالك غير متاحة حاليًا — تُحجب تعديلات الحسابات وصلاحيات المالك الحصرية لحين عودة الخدمة.",
      },
      { status: 503 },
    );
  }

  if (source.action === "link_doctor") {
    if (!ownerAuth.isVerifiedOwner) {
      await recordAudit({
        action: "user.protected_owner.denied",
        entity: "user",
        entityId: id,
        entityLabel: String(id),
        details: { المحاولة: "ربط أو فك ربط حساب مستخدم بجهة طبيب دون هوية المالك المرتبط" },
        actor: session.username,
        actorRole: session.role,
      }).catch(() => {});
      return NextResponse.json(
        { message: "ربط حسابات المستخدمين بجهات الأطباء صلاحية حصرية للمالك المرتبط." },
        { status: 403 },
      );
    }
    // Unlink requires an explicit null. Do not coerce a missing, invalid,
    // or non-numeric value into a write that removes the current doctor.
    const partyId = source.partyId;
    if (partyId !== null &&
        (typeof partyId !== "number" || !Number.isSafeInteger(partyId) || partyId <= 0)) {
      return NextResponse.json(
        { message: "معرّف الطبيب غير صالح. لفك الربط، أرسل قيمة فارغة صراحةً." },
        { status: 400 },
      );
    }
    const updated = await linkUserDoctor(id, partyId, {
      actor: session.username,
      actorRole: session.role,
      reason: "ربط حساب الطبيب بجهته",
    });
    if (!updated) {
      return NextResponse.json(
        { message: "الجهة ليست طبيبًا فاعلًا، أو المستخدم غير موجود." },
        { status: 404 },
      );
    }
    await recordAudit({
      action: ownerAuth.boundOwnerUserId === id ? "owner_identity.clinician_link" : "user.update",
      entity: "user",
      entityId: id,
      entityLabel: updated.username,
      details: {
        الربط: partyId ? `طبيب رقم ${partyId}` : "فكّ الربط",
        ...(ownerAuth.boundOwnerUserId === id ? { نفس_تسجيل_الدخول: true } : {}),
      },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(updated);
  }

  const patch: {
    displayName?: string;
    role?: string;
    isActive?: boolean;
    passwordHash?: string;
    specialty?: string;
    branch?: string;
    permissions?: DoctorPermissions;
    commissionConfig?: DoctorCommissionConfig;
    clearCommissionConfig?: boolean;
  } = {};

  if (typeof source.displayName === "string") {
    const displayName = source.displayName.trim();
    if (!displayName || displayName.length > 80) {
      return NextResponse.json({ message: "اكتب الاسم الظاهر." }, { status: 400 });
    }
    patch.displayName = displayName;
  }
  if (source.role !== undefined) {
    if (!isRole(source.role)) return NextResponse.json({ message: "دور غير معروف." }, { status: 400 });
    patch.role = source.role;
  }
  if (typeof source.isActive === "boolean") patch.isActive = source.isActive;
  if (typeof source.password === "string" && source.password) {
    if (source.password.length < 8) {
      return NextResponse.json({ message: "كلمة المرور يجب ألا تقل عن 8 أحرف." }, { status: 400 });
    }
    patch.passwordHash = await hashPassword(source.password);
  }

  if (typeof source.specialty === "string") patch.specialty = source.specialty.trim();
  if (typeof source.branch === "string") patch.branch = source.branch.trim();
  const rawPermissions =
    source.permissions && typeof source.permissions === "object" && !Array.isArray(source.permissions)
      ? (source.permissions as Record<string, unknown>)
      : null;
  if (rawPermissions) {
    patch.permissions = rawPermissions as unknown as DoctorPermissions;
  }

  if (source.commissionConfig === null) {
    patch.clearCommissionConfig = true;
  } else if (source.commissionConfig !== undefined) {
    const checked = validateDoctorCommissionConfigInput(source.commissionConfig);
    if (!checked.ok) return NextResponse.json({ message: checked.message }, { status: 400 });
    patch.commissionConfig = checked.value;
  }
  const commissionReason =
    typeof source.reason === "string" && source.reason.trim()
      ? source.reason.trim().slice(0, 300)
      : null;

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ message: "لا يوجد ما يُحدَّث." }, { status: 400 });
  }

  try {
    const users = await listUsers();
    const target = users.find((user) => user.id === id);
    if (!target) {
      return NextResponse.json({ message: "المستخدم غير موجود." }, { status: 404 });
    }

    if (ownerAuth.boundOwnerUserId === id) {
      if (session.userId !== id) {
        await recordAudit({
          action: "user.protected_owner.denied",
          entity: "user",
          entityId: id,
          entityLabel: target.username,
          details: {
            المحاولة: "تعديل أو تعطيل حساب المالك المحمي من قِبل مدير آخر",
            الحقول: Object.keys(patch).filter((k) => k !== "passwordHash"),
            محاولة_كلمة_مرور: patch.passwordHash !== undefined,
          },
          actor: session.username,
          actorRole: session.role,
        }).catch(() => {});
        return NextResponse.json(
          { message: "حساب المالك المرتبط محمي ولا يمكن لمدير آخر تعطيله أو تعديل صلاحياته." },
          { status: 403 },
        );
      }
      if (!ownerAuth.isVerifiedOwner) {
        return NextResponse.json(
          { message: "تغيّرت حالة إثبات هوية المالك لهذا الحساب — يلزم استعادة الربط قبل التعديل." },
          { status: 403 },
        );
      }
      if (patch.isActive === false || (patch.role !== undefined && patch.role !== target.role)) {
        return NextResponse.json(
          {
            message:
              "لا يمكن تعطيل حساب المالك المرتبط أو تغيير دوره قبل إلغاء الربط عبر جهة الإصدار المستقلة.",
          },
          { status: 403 },
        );
      }
    }

    if (target.role === "admin") {
      if (target.id !== session.userId && !ownerAuth.isVerifiedOwner) {
        await recordAudit({
          action: "user.protected_owner.denied",
          entity: "user",
          entityId: id,
          entityLabel: target.username,
          details: { المحاولة: "تعديل أو تعطيل حساب مدير آخر دون هوية المالك المرتبط" },
          actor: session.username,
          actorRole: session.role,
        }).catch(() => {});
        return NextResponse.json(
          { message: "تعديل أو تعطيل حسابات المديرين صلاحية حصرية للمالك المرتبط." },
          { status: 403 },
        );
      }
      if (target.id === session.userId && patch.isActive === false) {
        return NextResponse.json({ message: "لا يمكنك تعطيل حسابك الحالي." }, { status: 403 });
      }
      if (patch.permissions) {
        return NextResponse.json(
          { message: "تُدار صلاحيات حسابات الإدارة من لوحة صلاحيات الموظفين للمالك المعتمد فقط." },
          { status: 403, headers: { "Cache-Control": "private, no-store" } },
        );
      }
    }
    if (patch.permissions && patch.role === "admin") {
      return NextResponse.json(
        { message: "تُدار صلاحيات حسابات الإدارة من لوحة صلاحيات الموظفين للمالك المعتمد فقط." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (rawPermissions && Object.hasOwn(rawPermissions, "moduleVisibility")) {
      return NextResponse.json(
        { message: "تُدار إعدادات إظهار وإخفاء الوحدات من قسم «إظهار وإخفاء الوحدات» للمالك الموثّق فقط." },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (patch.passwordHash !== undefined && !ownerAuth.isVerifiedOwner) {
      await recordAudit({
        action: "user.protected_owner.denied",
        entity: "user",
        entityId: id,
        entityLabel: target.username,
        details: { المحاولة: "إعادة تعيين كلمة مرور دون هوية المالك المرتبط" },
        actor: session.username,
        actorRole: session.role,
      }).catch(() => {});
      return NextResponse.json(
        { message: "إعادة تعيين كلمات مرور المستخدمين صلاحية حصرية للمالك المرتبط." },
        { status: 403 },
      );
    }

    if (patch.role !== undefined && patch.role !== target.role && !ownerAuth.isVerifiedOwner) {
      await recordAudit({
        action: "user.protected_owner.denied",
        entity: "user",
        entityId: id,
        entityLabel: target.username,
        details: { المحاولة: "تغيير دور مستخدم دون هوية المالك المرتبط", الدور_المطلوب: patch.role },
        actor: session.username,
        actorRole: session.role,
      }).catch(() => {});
      return NextResponse.json(
        { message: "تغيير أدوار المستخدمين صلاحية حصرية للمالك المرتبط." },
        { status: 403 },
      );
    }

    const isFinanceStaff = (role: string) => role === "cashier" || role === "accountant";
    if (patch.permissions && (isFinanceStaff(target.role) || isFinanceStaff(patch.role ?? target.role) ||
      (rawPermissions && Object.hasOwn(rawPermissions, "financeAccess")))) {
      return NextResponse.json(
        { message: "عدّل أذونات أمين الصندوق أو المحاسب من لوحة الصلاحيات المخصصة. احفظ بيانات الحساب الأساسية دون الأذونات." },
        { status: 409, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (patch.permissions && rawPermissions) {
      const prevCanCancel = target.permissions?.canCancelMistakenInvoices === true;
      const explicitCanCancel =
        typeof rawPermissions.canCancelMistakenInvoices === "boolean"
          ? rawPermissions.canCancelMistakenInvoices
          : prevCanCancel;
      if (explicitCanCancel !== prevCanCancel && !ownerAuth.isVerifiedOwner) {
        await recordAudit({
          action: "user.protected_owner.denied",
          entity: "user",
          entityId: id,
          entityLabel: target.username,
          details: {
            المحاولة: explicitCanCancel
              ? "منح إذن إلغاء فاتورة صادرة بالخطأ دون هوية المالك المرتبط"
              : "سحب إذن إلغاء فاتورة صادرة بالخطأ دون هوية المالك المرتبط",
          },
          actor: session.username,
          actorRole: session.role,
        }).catch(() => {});
        return NextResponse.json(
          {
            message:
              "منح أو سحب إذن «إلغاء فاتورة صادرة بالخطأ» صلاحية حصرية للمالك المرتبط.",
          },
          { status: 403 },
        );
      }
      patch.permissions = {
        ...patch.permissions,
        canCancelMistakenInvoices: explicitCanCancel,
      };
    }

    const droppingAdmin =
      patch.isActive === false || (patch.role !== undefined && patch.role !== "admin");
    if (droppingAdmin) {
      if (target.role === "admin" && target.isActive && (await countActiveAdmins()) <= 1) {
        return NextResponse.json(
          { message: "لا يمكن إيقاف آخر مدير أو تغيير دوره. عيّن مديرًا آخر أولًا." },
          { status: 409 },
        );
      }
    }

    const permissionConflict = () => NextResponse.json(
      { message: "تغيّرت أذونات موظف الاستقبال أو لم تُحمّل. حدّث المستخدمين وراجع الأذونات قبل الحفظ." },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
    if (patch.permissions && target.role !== "reception") {
      if (rawPermissions?.canEditPatientName === true) return NextResponse.json({ message: "إذن اسم المريض لحساب استقبال ومن لوحة المالك فقط." }, { status: 403 });
      delete patch.permissions.canEditPatientName;
    }
    const needsReceptionPrecondition = Boolean(patch.permissions && target.role === "reception");
    if (needsReceptionPrecondition && target.receptionPermissionRevision !== source.receptionPermissionRevision) {
      return permissionConflict();
    }
    const receptionPermissionsPrecondition = needsReceptionPrecondition
      ? await readReceptionPermissionsPrecondition(id, source.receptionPermissionRevision)
      : null;
    if (needsReceptionPrecondition && !receptionPermissionsPrecondition) return permissionConflict();
    if (patch.permissions && receptionPermissionsPrecondition) {
      const previous = receptionPermissionsPrecondition.permissions ? JSON.parse(receptionPermissionsPrecondition.permissions) : {};
      const parsedPrevious = parseDoctorPermissions(receptionPermissionsPrecondition.permissions, "reception");
      for (const centralKey of RECEPTION_CENTRAL_ONLY_KEYS) {
        const incoming = rawPermissions?.[centralKey];
        if (incoming !== undefined && incoming !== (parsedPrevious[centralKey] === true)) {
          return NextResponse.json(
            {
              message:
                centralKey === "canEditPatientName"
                  ? "إذن اسم المريض يُدار من لوحة المالك فقط."
                  : "تُدار صلاحيات الاستقبال التفصيلية من لوحة صلاحيات الموظفين للمالك فقط.",
            },
            { status: 403 },
          );
        }
        delete (patch.permissions as unknown as Record<string, unknown>)[centralKey];
        if (previous && Object.hasOwn(previous, centralKey)) {
          (patch.permissions as unknown as Record<string, unknown>)[centralKey] = previous[centralKey];
        }
      }
      if (previous && Object.hasOwn(previous, "moduleVisibility")) {
        (patch.permissions as unknown as Record<string, unknown>).moduleVisibility = previous.moduleVisibility;
      }
    }


    const doctorPermissionConflict = () => NextResponse.json(
      { message: "تغيّرت أذونات الطبيب أو لم تُحمّل. أغلق نافذة التعديل وحدّث المستخدمين، ثم راجع الأذونات قبل الحفظ." },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
    if (Object.hasOwn(source, "doctorPermissionsRevision") && target.role !== "doctor") {
      return doctorPermissionConflict();
    }
    if (patch.permissions && patch.role !== undefined && patch.role !== target.role &&
      (target.role === "doctor" || patch.role === "doctor")) {
      return NextResponse.json(
        { message: "احفظ تغيير دور الطبيب أولًا من دون الأذونات، ثم افتح الحساب من جديد لتعديلها." },
        { status: 409, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const forbidden = () => NextResponse.json(
      { message: "تُعدّل قيود التقويم وحدها من لوحة المالك لحساب طبيب نشط." }, { status: 403 });
    if (target.role !== "doctor" && hasWorkspaceLimits(rawPermissions)) return forbidden();
    const needsDoctorPrecondition = Boolean(patch.permissions && target.role === "doctor");
    if (needsDoctorPrecondition && (!target.doctorPermissionsRevision || target.doctorPermissionsRevision !== source.doctorPermissionsRevision)) {
      return doctorPermissionConflict();
    }
    const doctorPermissionsPrecondition = needsDoctorPrecondition
      ? await readDoctorPermissionsPrecondition(id, source.doctorPermissionsRevision)
      : null;
    if (needsDoctorPrecondition && !doctorPermissionsPrecondition) return doctorPermissionConflict();

    let doctorPermissionDelta: Partial<DoctorPermissions> | undefined;
    if (doctorPermissionsPrecondition && patch.permissions && (patch.role ?? target.role) === "doctor") {
      const delta = doctorPermissionDraftDelta(doctorPermissionsPrecondition.permissions, patch.permissions);
      if (!delta) return NextResponse.json({ message: "صيغة أذونات الطبيب غير صالحة." }, { status: 400 });
      // Do not resend the normalized form as a replacement for the raw stored document.
      delete patch.permissions;
      if (Object.keys(delta).length) doctorPermissionDelta = delta;
    }
    const editingOrtho = hasWorkspaceLimits(doctorPermissionDelta);
    if (editingOrtho && (!ownerAuth.isVerifiedOwner || ownerAuth.boundOwnerUserId !== session.userId ||
      !ownerAuth.authorizationFingerprint || !ownerAuth.bindingVersionHash || session.userId === id ||
      !target.isActive || !isolatedWorkspaceLimits(rawPermissions ?? undefined) ||
      Object.keys(source).length !== 2 || Object.keys(patch).length)) return forbidden();
    const permissionsChanged = Boolean(patch.permissions || doctorPermissionDelta);
    if (!Object.keys(patch).length && !doctorPermissionDelta) {
      return NextResponse.json(target, { headers: { "Cache-Control": "private, no-store",
        ...(doctorPermissionsPrecondition ? { "X-Doctor-Permission-Audit": "unchanged" } : {}) } });
    }

    const atomicDoctorPermissionAudit = Boolean(doctorPermissionsPrecondition) &&
      isIsolatedDoctorPermissionChange(patch, doctorPermissionDelta);
    const previous = patch.commissionConfig || patch.clearCommissionConfig ? target : null;
    let pending = false;
    // Only exact panel deltas are eligible. Full legacy forms, extra fields,
    // grants, unchanged flags and mixed updates cannot select this path.
    const candidate = !editingOrtho && ownerAuth.isVerifiedOwner && ownerAuth.boundOwnerUserId === session.userId &&
      ownerAuth.authorizationFingerprint && ownerAuth.bindingVersionHash && session.userId !== id && doctorPermissionDelta &&
      !Object.keys(patch).length && Object.keys(source).length === 2 && rawPermissions &&
      Object.keys(rawPermissions).length === Object.keys(doctorPermissionDelta).length &&
      Object.values(rawPermissions).every(value => value === false);
    const verifyOwner = async (client: import("@/lib/db").DbClient) => {
      const fresh = await evaluateOwnerAuthorityForSession(session, client);
      return fresh.isVerifiedOwner && fresh.boundOwnerUserId === session.userId &&
        fresh.authorizationFingerprint === ownerAuth.authorizationFingerprint &&
        fresh.bindingVersionHash === ownerAuth.bindingVersionHash;
    };
    const updated = await updateUser(id, {
      ...(editingOrtho ? { verifyOrthoOwner: verifyOwner } : {}),
      ...(candidate ? { emergencyReview: {
        verify: verifyOwner,
        pending: () => { pending = true; },
      } } : {}),
      ...patch,
      ...(atomicDoctorPermissionAudit ? { atomicDoctorPermissionAudit: true } : {}),
      profileAuditActorId: session.userId,
      ...(patch.permissions ? { permissionWriteRole: target.role } : {}),
      ...(receptionPermissionsPrecondition ? { receptionPermissionsPrecondition } : {}),
      ...(doctorPermissionsPrecondition ? { doctorPermissionsPrecondition } : {}),
      ...(doctorPermissionDelta ? { doctorPermissionDelta } : {}),
    }, {
      actor: session.username,
      actorRole: session.role,
      reason: commissionReason,
    });
    if (!updated) return needsReceptionPrecondition ? permissionConflict()
      : needsDoctorPrecondition ? doctorPermissionConflict()
      : patch.permissions ? NextResponse.json(
          { message: "تغيّر دور الحساب أثناء التعديل. حدّث الصفحة وراجع الأذونات قبل الحفظ." },
          { status: 409, headers: { "Cache-Control": "private, no-store" } },
        )
      : NextResponse.json({ message: "المستخدم غير موجود." }, { status: 404 });

    if (permissionsChanged && !doctorPermissionDelta) {
      const prevCanCancel = target.permissions?.canCancelMistakenInvoices === true;
      const nextCanCancel = updated.permissions?.canCancelMistakenInvoices === true;
      await recordAudit({
        action:
          updated.role === "cashier" ||
          updated.role === "accountant" ||
          updated.role === "reception" ||
          updated.role === "admin"
            ? "user.finance-permissions.update"
            : "doctor.permissions.update",
        entity: "user",
        entityId: id,
        entityLabel: updated.username,
        details:
          updated.role === "reception"
            ? {
                المستخدم: updated.displayName,
                تحصيل_مدفوعات_المرضى: updated.permissions?.canCollectPayments === true,
                طباعة_سنداته: updated.permissions?.canPrintOwnReceipts === true,
                إلغاء_فاتورة_بالخطأ: nextCanCancel,
                ...(prevCanCancel !== nextCanCancel
                  ? { تغير_إلغاء_الفاتورة: `${prevCanCancel ? "ممنوح" : "غير ممنوح"} ← ${nextCanCancel ? "ممنوح" : "غير ممنوح"}` }
                  : {}),
              }
            : updated.role === "admin"
              ? {
                  المستخدم: updated.displayName,
                  إلغاء_فاتورة_بالخطأ: nextCanCancel,
                }
              : updated.role === "cashier" || updated.role === "accountant"
                ? { المستخدم: updated.displayName, الصلاحيات: "تعديل تفصيلي" }
                : { الطبيب: updated.displayName, الصلاحيات: "تعديل تفصيلي" },
        actor: session.username,
        actorRole: session.role,
      }).catch(() => {});
    }

    if ((patch.commissionConfig || patch.clearCommissionConfig) && !updated.partyId) {
      await recordAudit({
        action: "doctor.commission.update",
        entity: "user",
        entityId: id,
        entityLabel: updated.username,
        details: {
          الطبيب: updated.displayName,
          قبل_القيمة: previous?.commissionConfig ?? null,
          بعد_القيمة: patch.clearCommissionConfig ? null : patch.commissionConfig,
          ملاحظة: "حسابٌ بلا جهة طبيب — لا أثر على العمولات حتى يُربط، ويسري من لحظة الربط",
          السبب: commissionReason,
        },
        actor: session.username,
        actorRole: session.role,
      }).catch(() => {});
    }
    return NextResponse.json(updated, { headers: { "Cache-Control": "private, no-store",
      ...(pending ? { "X-Doctor-Permission-Audit": "pending" } : {}) } });
  } catch (error) {
    if (error instanceof DoctorAuditUnavailable) {
      return NextResponse.json({ message: "تعذّر تسجيل التدقيق. لم يُحفظ التعديل." },
        { status: 503, headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json({ message: "تعذّر حفظ التعديل." }, { status: 500 });
  }
}
