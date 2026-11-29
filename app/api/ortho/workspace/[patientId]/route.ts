import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import {
  evaluateOrthoPermission,
  NO_STORE_HEADERS,
  orthoForbiddenResponse,
} from "@/lib/ortho-privacy-server";
import {
  filterWorkspaceByPrivacy,
  loadOrthoWorkspaceRecord,
  orthoWorkspaceCaseBelongsToPatient,
  listSavedOrthoScopes,
  listOrthoWorkspaceRevisions,
  loadOrthoWorkspaceRevision,
} from "@/lib/ortho-workspace-store";
import { listPatientDocuments, recordAudit } from "@/lib/db";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

function parsePatientId(raw: string): number | null {
  const n = Number(raw);
  return /^[1-9]\d*$/.test(raw) && n <= 2147483647 ? n : null;
}

const invalidCase = () => NextResponse.json({ message: "معرّف حالة التقويم غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
const missingCase = () => NextResponse.json({ message: "حالة التقويم غير موجودة لهذا المريض." }, { status: 404, headers: NO_STORE_HEADERS });

function optionalId(params: URLSearchParams, key: string): number | null | undefined {
  const values = params.getAll(key);
  if (values.length === 0) return null;
  return values.length === 1 ? parsePatientId(values[0]) ?? undefined : undefined;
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

  const params = new URL(req.url).searchParams;
  const orthoCaseId = optionalId(params, "orthoCaseId");
  const revision = optionalId(params, "revision");
  if (revision === undefined) return NextResponse.json({ message: "رقم الإصدار غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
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

  if (params.get("view") === "cases") {
    if (orthoCaseId !== null || revision !== null) return invalidCase();
    return NextResponse.json({ cases: await listSavedOrthoScopes(patientId) }, { headers: NO_STORE_HEADERS });
  }
  if (orthoCaseId !== null && !await orthoWorkspaceCaseBelongsToPatient(patientId, orthoCaseId)) return missingCase();
  const record = revision === null
    ? await loadOrthoWorkspaceRecord(patientId, orthoCaseId)
    : await loadOrthoWorkspaceRevision(patientId, orthoCaseId, revision);
  if (!record) return NextResponse.json({ message: "الإصدار غير موجود في هذا السجل." }, { status: 404, headers: NO_STORE_HEADERS });

  const { filtered, hiddenSections } = filterWorkspaceByPrivacy(record, evalRes.access);
  const caseDocuments = evalRes.access.permissions["photos.view"]
    ? (await listPatientDocuments(patientId, session.role === "admin")).filter(doc => doc.orthoCaseId === orthoCaseId && doc.isImage)
    : [];
  const byId = new Map(caseDocuments.map(doc => [doc.id, doc]));
  const savedIds = new Set<number>();
  const media = filtered.orthoCoreCase?.media;
  if (filtered.orthoCoreCase && Array.isArray(media)) {
    // A stored link is never authority to show another case's image or a hidden document's notes.
    filtered.orthoCoreCase.media = media.flatMap(item => {
      if (!item || typeof item !== "object" || (item.orthoCaseId != null && item.orthoCaseId !== orthoCaseId)) return [];
      const match = typeof item.originalUrl === "string"
        ? /^\/api\/documents\/([1-9]\d*)$/.exec(item.originalUrl)
        : typeof item.id === "string" && /^doc-([1-9]\d*)$/.exec(item.id);
      const doc = match && byId.get(Number(match[1]));
      if (!doc) return [];
      savedIds.add(doc.id);
      const entry = { ...item, originalUrl: `/api/documents/${doc.id}` };
      const derived = typeof item.derivedUrl === "string" && /^\/api\/documents\/([1-9]\d*)$/.exec(item.derivedUrl);
      const child = derived && byId.get(Number(derived[1]));
      if (child && child.parentDocumentId === doc.id) savedIds.add(child.id);
      else delete entry.derivedUrl;
      return [entry];
    });
  }
  const documents = caseDocuments.filter(doc => (orthoCaseId !== null && revision === null) || savedIds.has(doc.id))
    .map(({ id, title, parentDocumentId, removedAt }) => ({ id, title, parentDocumentId, removedAt }));
  const revisions = await listOrthoWorkspaceRevisions(patientId, orthoCaseId);
  return NextResponse.json({ workspace: filtered, revisions, hiddenSections, documents }, { headers: NO_STORE_HEADERS });
}
