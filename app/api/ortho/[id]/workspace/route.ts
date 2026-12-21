import { NextResponse } from "next/server";
import { getPool, recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { readCaseFinancialReference } from "@/lib/ortho-financial-reference-db";
import { logOrthoPrivacyAudit, resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import {
  getHydratedOrthoWorkspace,
  saveOrthoWorkspace,
  type ExtendedWorkspaceWriteCommand,
} from "@/lib/ortho-workspace-db";
import { filterPatientCaseForPermissions } from "@/lib/orthocore/orthoPermissions";
import type { PatientCase } from "@/lib/orthocore/types";
import { canAccessPatient } from "@/lib/patient-access";
import { canViewMoney } from "@/lib/roles";
import { MESSAGES_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

// Preserve Mini's strict clinical-role boundary (admin & doctor only)
const CLINICAL_ROLES = new Set(["admin", "doctor"]);

async function loadFinancialReference(patientId: number, caseId: number) {
  const client = await getPool().connect();
  try {
    return await readCaseFinancialReference(client, patientId, caseId);
  } finally {
    client.release();
  }
}

const ALLOWED_COMMANDS = new Set<ExtendedWorkspaceWriteCommand>([
  "update_overview",
  "update_questionnaire",
  "update_exam",
  "update_diagnosis",
  "approve_diagnosis",
  "update_plan",
  "approve_plan",
  "save_analysis",
  "approve_ceph",
  "save_session",
  "update_retention",
  "save_custom_report",
  "blind_entry_session",
  "sync_workspace",
  "update_consent",
]);

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!CLINICAL_ROLES.has(session.role)) {
    return NextResponse.json(
      { message: "لا تملك صلاحية عرض مساحة عمل تقويم الأسنان." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const data = await getHydratedOrthoWorkspace(caseId);
  if (!data) {
    return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  if (!(await canAccessPatient(session, data.patient.id))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بالاطلاع على ملف هذا المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(data.patient.id),
    caseId: String(caseId),
    caseNumber: data.workspace.caseNumber,
    doctorName: data.workspace.assignedDoctor,
  });

  if (!perms.permissions["ortho.module.access"]) {
    await logOrthoPrivacyAudit({
      actorId: String(session.userId),
      actorName: session.username,
      actorRole: session.role,
      action: "DENIED_ACCESS",
      permissionKey: "ortho.module.access",
      scopeType: "case",
      scopeValue: String(caseId),
      details: "Blocked workspace read (module access denied)",
    });
    return NextResponse.json(
      { message: "وحدة تقويم الأسنان محجوبة لهذا الحساب." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const filteredWorkspace = filterPatientCaseForPermissions(data.workspace, perms);
  filteredWorkspace.workspaceVersion = data.version;

  if (
    !perms.blindEntryMode &&
    canViewMoney(session.role) &&
    (perms.isOwner || perms.permissions["ortho.finance.view"]) &&
    perms.fieldMatrix.finance.canRead
  ) {
    filteredWorkspace.financialReference = await loadFinancialReference(data.patient.id, caseId);
  } else {
    delete filteredWorkspace.financialReference;
  }

  return NextResponse.json(
    {
      caseId,
      patientId: data.patient.id,
      version: data.version,
      governance: data.governance,
      workspace: filteredWorkspace,
      permissions: perms.permissions,
      fieldMatrix: perms.fieldMatrix,
      isOwner: perms.isOwner,
      canManagePrivacy: perms.canManagePrivacy,
      blindEntryMode: perms.blindEntryMode,
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!CLINICAL_ROLES.has(session.role)) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تعديل أو إدخال بيانات التقويم." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const existing = await getHydratedOrthoWorkspace(caseId);
  if (!existing) {
    return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  if (!(await canAccessPatient(session, existing.patient.id))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بتعديل ملف هذا المريض." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(existing.patient.id),
    caseId: String(caseId),
    caseNumber: existing.workspace.caseNumber,
    doctorName: existing.workspace.assignedDoctor,
  });

  if (!perms.permissions["ortho.module.access"]) {
    return NextResponse.json(
      { message: "وحدة تقويم الأسنان محجوبة لهذا الحساب." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const canWrite =
    perms.isOwner ||
    perms.permissions["ortho.data.edit"] ||
    perms.permissions["ortho.data.create"] ||
    perms.permissions["ortho.adjustments.record"] ||
    perms.permissions["ortho.measurement.perform"] ||
    perms.permissions["ortho.measurement.edit"] ||
    perms.permissions["ortho.measurement.approve"] ||
    perms.permissions["ortho.diagnosis.approve"] ||
    perms.permissions["ortho.plan.approve"] ||
    perms.permissions["ortho.presentation.create"];

  if (!canWrite) {
    await logOrthoPrivacyAudit({
      actorId: String(session.userId),
      actorName: session.username,
      actorRole: session.role,
      action: "DENIED_ACCESS",
      permissionKey: "ortho.data.edit",
      scopeType: "case",
      scopeValue: String(caseId),
      details: "Blocked workspace update",
    });
    return NextResponse.json(
      { message: "لا تملك صلاحية تعديل أو إدخال بيانات التقويم." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: {
    command?: ExtendedWorkspaceWriteCommand;
    expectedVersion?: number;
    clientRequestId?: string;
    educationalPhotoConsent?: boolean;
    workspace?: PatientCase;
  };
  try {
    body = await readJsonBody(request, MESSAGES_BODY_LIMIT_BYTES);
  } catch (error) {
    return (
      bodyErrorResponse(error) ??
      NextResponse.json({ message: "بيانات غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS })
    );
  }

  if (body.command && !ALLOWED_COMMANDS.has(body.command)) {
    return NextResponse.json({ message: "أمر الحفظ غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const expectedVersion =
    typeof body.expectedVersion === "number" && Number.isInteger(body.expectedVersion)
      ? body.expectedVersion
      : typeof body.workspace?.workspaceVersion === "number" && Number.isInteger(body.workspace.workspaceVersion)
        ? body.workspace.workspaceVersion
        : undefined;

  const isConsentOnly =
    body.command === "update_consent" && (!body.workspace || typeof body.workspace !== "object");

  if (!isConsentOnly && (!body.workspace || typeof body.workspace !== "object")) {
    return NextResponse.json({ message: "ملف مساحة العمل مطلوب." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const incomingWs = body.workspace ?? existing.workspace;
  const canReadAnyAnalyses =
    perms.fieldMatrix.measurements_ceph.canRead ||
    perms.fieldMatrix.measurements_photo.canRead ||
    perms.fieldMatrix.measurements_3d.canRead ||
    perms.fieldMatrix.measurements_cast.canRead;

  const targetWorkspace: PatientCase = {
    ...existing.workspace,
    ...incomingWs,
    questionnaire: perms.fieldMatrix.medical_history.canRead
      ? (incomingWs.questionnaire ?? existing.workspace.questionnaire)
      : existing.workspace.questionnaire,
    clinicalExam: perms.fieldMatrix.clinical_exam.canRead
      ? (incomingWs.clinicalExam ?? existing.workspace.clinicalExam)
      : existing.workspace.clinicalExam,
    media: perms.fieldMatrix.media.canRead ? (incomingWs.media ?? existing.workspace.media) : existing.workspace.media,
    analyses: canReadAnyAnalyses
      ? (incomingWs.analyses ?? existing.workspace.analyses)
      : existing.workspace.analyses,
    problems: perms.fieldMatrix.diagnosis.canRead
      ? (incomingWs.problems ?? existing.workspace.problems)
      : existing.workspace.problems,
    diagnosis: perms.fieldMatrix.diagnosis.canRead
      ? (incomingWs.diagnosis ?? existing.workspace.diagnosis)
      : existing.workspace.diagnosis,
    treatmentPlan: perms.fieldMatrix.treatment_plan.canRead
      ? (incomingWs.treatmentPlan ?? existing.workspace.treatmentPlan)
      : existing.workspace.treatmentPlan,
    sessions: perms.fieldMatrix.sessions.canRead
      ? (incomingWs.sessions ?? existing.workspace.sessions)
      : existing.workspace.sessions,
    retention: perms.fieldMatrix.retention.canRead
      ? (incomingWs.retention ?? existing.workspace.retention)
      : existing.workspace.retention,
    customReports: perms.fieldMatrix.reports.canRead
      ? (incomingWs.customReports ?? existing.workspace.customReports)
      : existing.workspace.customReports,
  };

  const clientRequestId =
    (typeof body.clientRequestId === "string" && body.clientRequestId.trim()) ||
    request.headers.get("x-idempotency-key")?.trim() ||
    null;

  const saved = await saveOrthoWorkspace({
    caseId,
    workspace: targetWorkspace,
    actor: session.username,
    actorUserId: session.userId,
    actorRole: session.role,
    expectedVersion,
    clientRequestId,
    command: body.command,
    educationalPhotoConsent:
      typeof body.educationalPhotoConsent === "boolean" ? body.educationalPhotoConsent : undefined,
    isOwner: perms.isOwner,
    permissions: perms.permissions,
    blindEntryMode: perms.blindEntryMode,
  });

  if (!saved.ok) {
    return NextResponse.json(
      {
        ok: false,
        code: saved.code,
        currentVersion: saved.currentVersion,
        message: saved.message,
      },
      { status: saved.status, headers: NO_STORE_HEADERS },
    );
  }

  if (!saved.idempotentReplay) {
    await recordAudit({
      action: "ortho.workspace_update",
      entity: "ortho_case",
      entityId: caseId,
      details: {
        patientId: existing.patient.id,
        command: body.command ?? "sync_workspace",
        version: saved.version,
        sessions: saved.workspace.sessions.length,
        media: saved.workspace.media.length,
      },
      actor: session.username,
      actorRole: session.role,
    });
    for (const ev of saved.auditEvents) {
      await recordAudit({
        action: ev,
        entity: "ortho_case",
        entityId: caseId,
        details: {
          patientId: existing.patient.id,
          version: saved.version,
          command: body.command ?? ev,
          educationalPhotoConsent:
            ev === "ortho.consent.update" ? saved.workspace.consents.photoEducationalConsent : undefined,
        },
        actor: session.username,
        actorRole: session.role,
      });
    }
  }

  const filteredSaved = filterPatientCaseForPermissions(saved.workspace, perms);
  filteredSaved.workspaceVersion = saved.version;
  if (
    canViewMoney(session.role) &&
    (perms.isOwner || perms.permissions["ortho.finance.view"]) &&
    perms.fieldMatrix.finance.canRead
  ) {
    filteredSaved.financialReference = await loadFinancialReference(existing.patient.id, caseId);
  } else {
    delete filteredSaved.financialReference;
  }

  return NextResponse.json(
    {
      ok: true,
      version: saved.version,
      idempotentReplay: Boolean(saved.idempotentReplay),
      workspace: filteredSaved,
    },
    { headers: NO_STORE_HEADERS },
  );
}
