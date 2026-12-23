import { isDeepStrictEqual } from "node:util";
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  evaluateOrthoPermission,
  NO_STORE_HEADERS,
  orthoForbiddenResponse,
} from "@/lib/ortho-privacy-server";
import {
  filterWorkspaceByPrivacy,
  loadOrthoWorkspaceRecord,
  orthoWorkspaceCaseBelongsToPatient,
  saveOrthoWorkspaceRecord,
} from "@/lib/ortho-workspace-store";
import type { OrthoWorkspaceRecord } from "@/lib/ortho-workspace-types";
import { canReadScanner, isScannerDraft } from "@/lib/mini-ortho-scanner";
import { scannerSources } from "@/lib/mini-ortho-scanner-draft";
import type { ResolvedOrthoAccess } from "@/lib/ortho-privacy";
import { getPool, recordAudit } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";
import { MINI_CAST_DRAFTS_KEY } from "@/lib/mini-ortho-cast-draft";
import { MINI_FRONTAL_DRAFTS_KEY } from "@/lib/mini-ortho-frontal-draft";
import { MINI_FACIAL_DRAFTS_KEY } from "@/lib/mini-ortho-facial-draft";

export const dynamic = "force-dynamic";

function parsePatientId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const invalidCase = () => NextResponse.json({ message: "معرّف حالة التقويم غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
const missingCase = () => NextResponse.json({ message: "حالة التقويم غير موجودة لهذا المريض." }, { status: 404, headers: NO_STORE_HEADERS });

function scopeOf(request: NextRequest): number | null | undefined {
  const values = new URL(request.url).searchParams.getAll("orthoCaseId");
  if (values.length === 0) return null;
  return values.length === 1 && /^[1-9][0-9]*$/.test(values[0])
    ? parsePatientId(values[0]) ?? undefined
    : undefined;
}

type ClinicalObject = Record<string, unknown>;

function clinicalObject(value: unknown): ClinicalObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as ClinicalObject : null;
}

function approved(value: ClinicalObject | null): boolean {
  return Boolean(value?.approvedAt || value?.approvedBy || value?.status === "approved");
}

// Generic autosave may append an authorized approval. Reopening or overwriting
// an existing approval requires a separate clinical command.
function admitApproval(before: unknown, after: unknown, allowed: boolean, actor: string, timestamp: string): boolean {
  const previous = clinicalObject(before);
  const next = clinicalObject(after);
  if (approved(previous)) return isDeepStrictEqual(previous, next);
  if (!approved(next)) return true;
  if (!next || !allowed) return false;
  next.approvedBy = actor;
  next.approvedAt = timestamp;
  return true;
}

function admitApprovalList(before: unknown, after: unknown, allowed: boolean, actor: string,
  timestamp: string, allApproved = false): boolean {
  if (after === undefined) return true;
  if (!Array.isArray(after)) return false;
  const previousById = new Map<string, ClinicalObject>();
  if (Array.isArray(before)) {
    for (const row of before) {
      const prior = clinicalObject(row);
      if (prior && typeof prior.id === "string") previousById.set(prior.id, prior);
    }
  }
  const ids = new Set<string>();
  for (const row of after) {
    const next = clinicalObject(row);
    if (!next || typeof next.id !== "string" || !next.id || ids.has(next.id)) return false;
    ids.add(next.id);
    if (allApproved && !approved(next)) return false;
    if (!admitApproval(previousById.get(next.id), next, allowed, actor, timestamp)) return false;
  }
  for (const [id, previous] of previousById) {
    if ((allApproved || approved(previous)) && !ids.has(id)) return false;
  }
  return true;
}

async function visibleWorkspace(record: OrthoWorkspaceRecord, access: ResolvedOrthoAccess,
  session: NonNullable<Awaited<ReturnType<typeof requireSession>>>) {
  const analyses = record.orthoCoreCase?.analyses;
  const sources = record.orthoCaseId !== null && Array.isArray(analyses) && analyses.some(isScannerDraft) &&
    canReadScanner(access) && await canAccessPatient(session, record.patientId, "canViewXrays")
    ? await scannerSources(getPool(), { patientId: record.patientId, caseId: record.orthoCaseId }) : undefined;
  return filterWorkspaceByPrivacy(record, access, sources);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ patientId: string }> },
) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (session.role !== "admin" && session.role !== "doctor") return orthoForbiddenResponse();
  const { patientId: rawId } = await context.params;
  const patientId = parsePatientId(rawId);
  if (!patientId) {
    return NextResponse.json({ message: "معرّف المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, patientId))) {
    return orthoForbiddenResponse("غير مصرّح لك بالوصول إلى ملف هذا المريض.");
  }

  const orthoCaseId = scopeOf(req);
  if (orthoCaseId === undefined) return invalidCase();
  const evalRes = await evaluateOrthoPermission(
    session,
    { permission: "records.read" },
    { patientId, orthoCaseId },
  );
  if (!evalRes.allowed || !evalRes.access) {
    await recordAudit({
      action: "ortho.access_denied",
      entity: "patient",
      entityId: String(patientId),
      entityLabel: `ملف تقويم مريض #${patientId}`,
      details: { المسار: "GET /api/ortho/workspace/[patientId]", السبب: evalRes.reason },
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});
    return orthoForbiddenResponse("غير مصرّح لك باستعراض مساحة عمل التقويم لهذا المريض.", {
      reason: evalRes.reason,
    });
  }

  if (orthoCaseId !== null && !await orthoWorkspaceCaseBelongsToPatient(patientId, orthoCaseId)) return missingCase();
  const record = await loadOrthoWorkspaceRecord(patientId, orthoCaseId);
  const { filtered, hiddenSections } = await visibleWorkspace(record, evalRes.access, session);

  return NextResponse.json(
    {
      workspace: filtered,
      hiddenSections,
      access: {
        moduleVisible: evalRes.access.moduleVisible,
        permissions: evalRes.access.permissions,
        sections: evalRes.access.sections,
        fields: evalRes.access.fields,
      },
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ patientId: string }> },
) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (session.role !== "admin" && session.role !== "doctor") return orthoForbiddenResponse();
  const { patientId: rawId } = await context.params;
  const patientId = parsePatientId(rawId);
  if (!patientId) {
    return NextResponse.json({ message: "معرّف المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (!(await canAccessPatient(session, patientId))) {
    return orthoForbiddenResponse("غير مصرّح لك بتعديل ملف هذا المريض.");
  }

  const orthoCaseId = scopeOf(req);
  if (orthoCaseId === undefined) return invalidCase();

  let parsedBody: { workspace?: Partial<OrthoWorkspaceRecord>; expectedRevision?: number };
  try {
    parsedBody = await readJsonBody<{
      workspace?: Partial<OrthoWorkspaceRecord>;
      expectedRevision?: number;
    }>(req, 512 * 1024);
  } catch (err) {
    const errRes = bodyErrorResponse(err);
    if (errRes) return errRes;
    return NextResponse.json({ message: "تعذّر قراءة بيانات الطلب." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const incoming = parsedBody?.workspace;
  if (!clinicalObject(incoming) || !incoming) {
    return NextResponse.json({ message: "بيانات مساحة العمل غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const dentitionStage = incoming.clinicalExam?.dentitionStage;
  if (dentitionStage !== undefined && !["deciduous", "mixed", "permanent"].includes(dentitionStage)) {
    return NextResponse.json({ message: "مرحلة الأسنان غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (incoming.orthoCaseId !== undefined && incoming.orthoCaseId !== orthoCaseId) return invalidCase();

  const evalRes = await evaluateOrthoPermission(
    session,
    { anyOfPermissions: ["records.edit", "records.blind_create"] },
    { patientId, orthoCaseId },
  );
  if (!evalRes.allowed || !evalRes.access) {
    await recordAudit({
      action: "ortho.access_denied",
      entity: "patient",
      entityId: String(patientId),
      entityLabel: `ملف تقويم مريض #${patientId}`,
      details: { المسار: "PUT /api/ortho/workspace/[patientId]", السبب: evalRes.reason },
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});
    return orthoForbiddenResponse("غير مصرّح لك بتعديل أو إدخال بيانات مساحة عمل التقويم.", {
      reason: evalRes.reason,
    });
  }

  if (orthoCaseId !== null && !await orthoWorkspaceCaseBelongsToPatient(patientId, orthoCaseId)) return missingCase();
  const current = await loadOrthoWorkspaceRecord(patientId, orthoCaseId);
  const perms = evalRes.access.permissions;

  if (parsedBody.expectedRevision !== current.revision) {
    return NextResponse.json({ message: "تغيّر إصدار السجل. حدّث الصفحة قبل الحفظ.", currentRevision: current.revision },
      { status: 409, headers: NO_STORE_HEADERS });
  }
  const timestamp = new Date().toISOString();
  const actor = session.username;
  const protectionDenied = () => orthoForbiddenResponse("التعديل المقترح يمس اعتمادًا سريريًا محميًا.");
  const sections = [
    ["diagnosisSummary", "diagnosis.approve"],
    ["treatmentPlan", "plan.approve"],
    ["facialPhoto", "measurements.approve"],
  ] as const;
  for (const [key, permission] of sections) {
    if (key in incoming && (!clinicalObject(incoming[key]) ||
      !admitApproval(current[key], incoming[key], perms[permission], actor, timestamp))) return protectionDenied();
  }
  if (!admitApprovalList(current.approvedAnalyses, incoming.approvedAnalyses,
    perms["measurements.approve"], actor, timestamp, true)) return protectionDenied();

  if ("orthoCoreCase" in incoming) {
    const next = clinicalObject(incoming.orthoCoreCase);
    const previous = clinicalObject(current.orthoCoreCase);
    if (!next && (previous || incoming.orthoCoreCase !== null)) return protectionDenied();
    if (next) {
      const clinicalSections = [
        ["diagnosis", "diagnosis.approve"],
        ["treatmentPlan", "plan.approve"],
        ["clinicalExam", "measurements.approve"],
      ] as const;
      for (const [key, permission] of clinicalSections) {
        if (!admitApproval(previous?.[key], next[key], perms[permission], actor, timestamp)) return protectionDenied();
      }
      // The nested case is saved as a whole, so missing arrays are removals.
      if (!admitApprovalList(previous?.analyses, next.analyses ?? [], perms["measurements.approve"], actor, timestamp)
        || !admitApprovalList(previous?.sessions, next.sessions ?? [], perms["sessions.approve"], actor, timestamp)) {
        return protectionDenied();
      }
    }
  }

  // Whole-form saves retain fields the editor cannot see or change.
  const sanitizedIncoming: Partial<OrthoWorkspaceRecord> = { ...incoming };
  delete sanitizedIncoming.approvedAnalyses;
  delete sanitizedIncoming.castInputs;
  delete sanitizedIncoming.facialPhoto;
  delete sanitizedIncoming.cbct;
  delete sanitizedIncoming.model3d;
  if (!perms["plan.approve"]) delete sanitizedIncoming.treatmentPlan;
  if (sanitizedIncoming.orthoCoreCase) {
    const nested = { ...sanitizedIncoming.orthoCoreCase };
    const previous = current.orthoCoreCase ?? {};
    for (const key of ["analyses", "cephAnalyses", MINI_CAST_DRAFTS_KEY, MINI_FRONTAL_DRAFTS_KEY, MINI_FACIAL_DRAFTS_KEY]) nested[key] = previous[key];
    if (!perms["photos.edit"]) nested.media = previous.media;
    if (!perms["plan.approve"]) nested.treatmentPlan = previous.treatmentPlan;
    sanitizedIncoming.orthoCoreCase = nested;
  }

  const saved = await saveOrthoWorkspaceRecord(
    patientId,
    sanitizedIncoming,
    session.username,
    parsedBody?.expectedRevision,
    {
      orthoCaseId, actorRole: session.role,
      authorize: async client => {
        const fresh = await evaluateOrthoPermission(session, { permission: "records.edit" }, { patientId, orthoCaseId }, client);
        return fresh.allowed && isDeepStrictEqual(fresh.access, evalRes.access);
      },
    },
  );
  if (!saved.ok) {
    return NextResponse.json(
      { message: saved.message, currentRevision: saved.currentRevision },
      { status: saved.status, headers: NO_STORE_HEADERS },
    );
  }

  if (!perms["records.read"]) {
    return NextResponse.json(
      { ok: true, blindReceipt: true, revision: saved.record.revision },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  const { filtered } = await visibleWorkspace(saved.record, evalRes.access, session);
  return NextResponse.json(
    { ok: true, workspace: filtered },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

/** Dedicated append-only operation; generic workspace updates still cannot alter analyses. */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ patientId: string }> },
) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE_HEADERS });
  if (session.role !== "admin" && session.role !== "doctor") return orthoForbiddenResponse();
  const { patientId: rawId } = await context.params;
  const patientId = parsePatientId(rawId);
  const orthoCaseId = scopeOf(req);
  if (!patientId || !orthoCaseId || patientId > 2147483647 || orthoCaseId > 2147483647) return invalidCase();
  const scope = { patientId, orthoCaseId };
  let input: unknown;
  try {
    input = await readJsonBody<unknown>(req, 24 * 1024);
  } catch (err) {
    return bodyErrorResponse(err) ?? NextResponse.json({ message: "تعذّر قراءة الرسم." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const command = clinicalObject(input);
  const isReview = command?.operation === "review-ceph-trace";
  const isScanner = command?.operation === "append-scanner-draft";
  const isCast = command?.operation === "append-cast-draft";
  const isFrontal = command?.operation === "append-frontal-draft";
  const isFacial = command?.operation === "append-facial-draft";
  if (!command || (!isReview && !isScanner && !isCast && !isFrontal && !isFacial && command.operation !== "append-ceph-draft") ||
    typeof command.expectedRevision !== "number" ||
    !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0 ||
    !clinicalObject(isReview ? command.review : isScanner ? command.scanner : isCast ? command.cast : isFrontal ? command.frontal : isFacial ? command.facial : command.trace)) {
    return NextResponse.json({ message: "طلب حفظ مسودة القياس غير صالح." }, { status: 422, headers: NO_STORE_HEADERS });
  }
  const requirement = isReview ? { permission: "ceph.approve", section: "ceph", field: "previousPhotos" } as const : isCast
    ? { permission: "cast_drafts.edit", section: "cast_drafts" } as const
    : { permission: "measurements.perform", section: isScanner ? "media" : (isFrontal || isFacial) ? "frontal_drafts" : "ceph", field: "previousPhotos" } as const;
  const access = await evaluateOrthoPermission(session, requirement, scope);
  if (!access.allowed || !access.access?.permissions["records.edit"] ||
    (isReview && ((session.role !== "doctor" && !access.access.isOwner) || !access.access.permissions["records.read"] || !await canAccessPatient(session, patientId, "canViewXrays"))) ||
    (isScanner && (!canReadScanner(access.access) || !await canAccessPatient(session, patientId, "canViewXrays"))) ||
    (isCast ? !access.access.permissions["records.read"] || !access.access.sections.exam : !access.access.permissions["photos.view"])) {
    return orthoForbiddenResponse();
  }
  const saved = await saveOrthoWorkspaceRecord(patientId, {}, session.username, command.expectedRevision, {
    orthoCaseId, actorRole: session.role,
    ...(isReview ? { cephReview: { input: command.review, actorUserId: session.userId } } : isScanner ? { scannerDraft: { input: command.scanner } } : isCast
      ? { castDraft: { input: command.cast } }
      : isFrontal
        ? { frontalDraft: { input: command.frontal } }
        : isFacial
          ? { facialDraft: { input: command.facial } }
          : { cephDraft: { input: command.trace } }),
    authorize: async client => {
      const fresh = await evaluateOrthoPermission(session, requirement, scope, client);
      return fresh.allowed && isDeepStrictEqual(fresh.access, access.access) &&
        (!isReview || session.role === "doctor" || fresh.access?.isOwner === true) &&
        ((!isScanner && !isReview) || await canAccessPatient(session, patientId, "canViewXrays", client));
    },
  });
  if (!saved.ok) return NextResponse.json({ message: saved.message, code: saved.code, currentRevision: saved.currentRevision },
    { status: saved.status, headers: NO_STORE_HEADERS });
  return NextResponse.json({ ok: true, revision: saved.record.revision, draftId: saved.draftId },
    { status: 201, headers: NO_STORE_HEADERS });
}
