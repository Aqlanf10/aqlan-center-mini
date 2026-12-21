import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { logOrthoPrivacyAudit, resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { getHydratedOrthoWorkspace } from "@/lib/ortho-workspace-db";
import { buildDeterministicEduCaseCode } from "@/lib/orthocore/aqlanAiEngine";
import { canAccessPatient } from "@/lib/patient-access";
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
      { message: "لا تملك صلاحية تصدير أو طباعة تقارير التقويم." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  let body: {
    caseId?: number | null;
    patientId?: string;
    format?: "pptx" | "pdf" | "print";
    anonymized?: boolean;
    approvedOnly?: boolean;
    selectedMediaIds?: string[];
    eyeMaskApplied?: boolean;
    preview?: boolean;
  };
  try {
    body = await readJsonBody<typeof body>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const format = body.format || "pptx";
  const anonymized = Boolean(body.anonymized);
  const approvedOnly = body.approvedOnly !== false;

  let numericCaseId = Number(body.caseId);
  if ((!Number.isInteger(numericCaseId) || numericCaseId <= 0) && typeof body.patientId === "string") {
    const m = /ortho-case-(\d+)/.exec(body.patientId);
    if (m) numericCaseId = Number(m[1]);
  }

  const hydrated =
    Number.isInteger(numericCaseId) && numericCaseId > 0
      ? await getHydratedOrthoWorkspace(numericCaseId)
      : null;

  if (!hydrated) {
    return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, hydrated.patient.id))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول لهذه الحالة." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(hydrated.patient.id),
    caseId: String(hydrated.orthoCase.id),
    caseNumber: hydrated.workspace.caseNumber,
    doctorName: hydrated.orthoCase.responsibleDoctorName ?? undefined,
  });

  if (perms.blindEntryMode || !perms.permissions["ortho.module.access"]) {
    return NextResponse.json(
      { message: "تصدير أو طباعة التقارير والعروض غير متاح وفق صلاحياتك الحالية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (format === "pptx") {
    if (!perms.isOwner && !perms.permissions["ortho.presentation.create"] && !perms.permissions["ortho.report.export"]) {
      return NextResponse.json(
        { message: "لا تملك صلاحية إنشاء وتصدير عروض الحالة (PPTX)." },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  } else if (!perms.isOwner && !perms.permissions["ortho.report.print"] && !perms.permissions["ortho.report.export"]) {
    return NextResponse.json(
      { message: "لا تملك صلاحية طباعة أو تصدير تقارير التقويم." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (!anonymized) {
    if (!perms.isOwner && !perms.permissions["ortho.report.export"]) {
      return NextResponse.json(
        {
          message:
            "لا تملك صلاحية تصدير تقارير تحتوي على بيانات هوية المريض الكاملة (ortho.report.export). يرجى تفعيل خيار إخفاء الهوية للتعليم (Anonymize).",
        },
        { status: 403, headers: NO_STORE_HEADERS },
      );
    }
  } else if (!perms.isOwner && !perms.permissions["ortho.presentation.anonymize"]) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تصدير العروض مجهولة الهوية." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const anonymizedCaseCode = buildDeterministicEduCaseCode(`${hydrated.workspace.id}:${hydrated.workspace.caseNumber}`);

  const selectedSet = new Set(body.selectedMediaIds ?? []);
  const includedMedia = selectedSet.size > 0 ? hydrated.workspace.media.filter((m) => selectedSet.has(m.id)) : [];
  const hasAnyMedia = selectedSet.size > 0 || includedMedia.length > 0;

  if (
    includedMedia.length !== selectedSet.size ||
    (selectedSet.size > 0 && !perms.isOwner && !perms.permissions["ortho.media.view"])
  ) {
    return NextResponse.json({ message: "غير مصرح بإدراج هذه الوسائط." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  if (anonymized && hasAnyMedia) {
    return NextResponse.json(
      {
        message:
          "لا يُسمح بإدراج صور أو أشعة المريض في التصدير مجهول الهوية؛ يجب استبعاد جميع الوسائط السريرية بالكامل ولا يُكتفى بوسم إخفاء الوجه.",
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!approvedOnly && !perms.isOwner && !perms.permissions["ortho.diagnosis.approve"]) {
    return NextResponse.json(
      {
        message:
          "تصدير المسودات غير المعتمدة محصور بالأطباء المصرّح لهم بالاعتماد أو مالك المركز؛ يرجى الإبقاء على خيار «السجلات المعتمدة فقط».",
      },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (body.preview === true) return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "PRESENTATION_EXPORT",
    permissionKey: anonymized ? "ortho.presentation.anonymize" : "ortho.report.export",
    scopeType: "patient",
    scopeValue: String(hydrated.patient.id),
    details: `format=${format}, anonymized=${anonymized}, approvedOnly=${approvedOnly}, code=${anonymizedCaseCode}`,
  });

  await recordAudit({
    action: "ortho.presentation_export",
    entity: "ortho_report",
    entityId: String(hydrated.orthoCase.id),
    details: {
      format,
      anonymized,
      approvedOnly,
      anonymizedCaseCode: anonymized ? anonymizedCaseCode : undefined,
      mediaCount: body.selectedMediaIds?.length ?? 0,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json(
    {
      ok: true,
      anonymizedCaseCode: anonymized ? anonymizedCaseCode : undefined,
    },
    { headers: NO_STORE_HEADERS },
  );
}
