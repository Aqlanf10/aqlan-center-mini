import { NextResponse } from "next/server";
import { findUserByUsername, recordAudit } from "@/lib/db";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  getAdjustmentContext,
  getAdjustmentLock,
  orthoAdjustmentPhotosAvailable,
  setAdjustmentLock,
} from "@/lib/ortho-adjustment-photos-db";
import {
  evaluateOrthoPermission,
  NO_STORE_HEADERS,
  orthoForbiddenResponse,
} from "@/lib/ortho-privacy-server";
import { canAccessPatient } from "@/lib/patient-access";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (session.role !== "admin" && session.role !== "doctor") {
    return orthoForbiddenResponse("اعتماد أو إعادة فتح الشدّة للأطباء والإدارة فقط.");
  }

  const adjustmentId = Number(id);
  if (!Number.isInteger(adjustmentId) || adjustmentId <= 0) {
    return NextResponse.json(
      { message: "رقم الشدّة غير صالح." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!(await orthoAdjustmentPhotosAvailable())) {
    return NextResponse.json(
      { code: "adjustment_photos_not_ready", message: "ميزة قفل واعتماد الشدّة لم تُفعّل في قاعدة البيانات بعد." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const adj = await getAdjustmentContext(adjustmentId, undefined, { readOnly: true });
  if (!adj) {
    return NextResponse.json(
      { message: "الشدّة غير موجودة." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }
  if (!(await canAccessPatient(session, adj.patient_id))) {
    return orthoForbiddenResponse("غير مصرّح لك.");
  }

  let body: { action?: "approve" | "reopen"; reason?: string };
  try {
    body = await readJsonBody<{ action?: "approve" | "reopen"; reason?: string }>(
      request,
      SETTINGS_BODY_LIMIT_BYTES,
    );
  } catch (error) {
    return (
      bodyErrorResponse(error) ??
      NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS })
    );
  }

  if (body.action === "approve") {
    const check = await evaluateOrthoPermission(
      session,
      { permission: "sessions.approve" },
      { patientId: Number(adj.patient_id), orthoCaseId: Number(adj.case_id) },
    );
    if (!check.allowed) {
      await recordAudit({
        action: "ortho.access_denied",
        entity: "ortho_adjustment",
        entityId: adjustmentId,
        details: { subAction: "ortho.adjustment.lock", reason: check.reason, caseId: adj.case_id },
        actor: session.username,
        actorRole: session.role,
      });
      return orthoForbiddenResponse("اعتماد وقفل الشدّة يتطلب صلاحية اعتماد الجلسات (sessions.approve).");
    }
    await setAdjustmentLock({ adjustmentId, locked: true, actor: session.username });
    // Coordinator hook: add "ortho.adjustment.lock" to lib/audit.ts.
    await recordAudit({
      action: "ortho.adjustment",
      entity: "ortho_adjustment",
      entityId: adjustmentId,
      details: { subAction: "ortho.adjustment.lock", patientId: adj.patient_id, caseId: adj.case_id },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      { ok: true, lock: await getAdjustmentLock(adjustmentId) },
      { headers: NO_STORE_HEADERS },
    );
  }

  if (body.action === "reopen") {
    const staff = await findUserByUsername(session.username);
    const check = await evaluateOrthoPermission(
      session,
      { permission: "records.reopen" },
      { patientId: Number(adj.patient_id), orthoCaseId: Number(adj.case_id) },
    );
    const ownerAuth = await evaluateOwnerAuthorityForSession(session);
    const isOwner = Boolean(
      staff?.isActive
      && staff.role === "admin"
      && ownerAuth.isVerifiedOwner
      && ownerAuth.boundOwnerUserId === session.userId,
    );
    if (!isOwner && !check.allowed) {
      await recordAudit({
        action: "ortho.access_denied",
        entity: "ortho_adjustment",
        entityId: adjustmentId,
        details: { subAction: "ortho.adjustment.reopen", reason: check.reason, caseId: adj.case_id },
        actor: session.username,
        actorRole: session.role,
      });
      return orthoForbiddenResponse(
        "إعادة فتح شدّة معتمدة ومقفلة محصورة بالمالك أو من يملك صلاحية إعادة فتح السجلات المعتمدة.",
      );
    }
    const reason = (body.reason || "").trim();
    if (reason.length < 4) {
      return NextResponse.json(
        { message: "يجب كتابة سبب واضح (4 أحرف على الأقل) لإعادة فتح الشدّة." },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    await setAdjustmentLock({ adjustmentId, locked: false, actor: session.username, reason });
    // Coordinator hook: add "ortho.adjustment.reopen" to lib/audit.ts.
    await recordAudit({
      action: "ortho.adjustment",
      entity: "ortho_adjustment",
      entityId: adjustmentId,
      details: {
        subAction: "ortho.adjustment.reopen",
        patientId: adj.patient_id,
        caseId: adj.case_id,
        reason,
      },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json(
      { ok: true, lock: await getAdjustmentLock(adjustmentId) },
      { headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { message: "إجراء غير معروف." },
    { status: 400, headers: NO_STORE_HEADERS },
  );
}
