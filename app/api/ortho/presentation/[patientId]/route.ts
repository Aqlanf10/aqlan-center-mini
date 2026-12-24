import { SETTING_DEFAULTS } from "@/lib/settings";
import { teachingPresentation } from "@/lib/ortho-teaching-presentation";
import { canAccessPatient } from "@/lib/patient-access";
import { scannerDocuments } from "@/lib/mini-ortho-scanner-draft";
import { canReadScanner, isScannerDraft, scannerStage } from "@/lib/mini-ortho-scanner";
import { verifyMiniCephRaster } from "@/lib/mini-ortho-ceph-trace";
import { verifyMiniFrontalRaster } from "@/lib/mini-ortho-frontal-trace";
import { verifyMiniFacialRaster, facialViewToPhotoMode } from "@/lib/mini-ortho-facial-trace";
import { presentationRecord } from "@/lib/ortho-presentation-records";
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  evaluateOrthoPermission,
  NO_STORE_HEADERS,
  orthoForbiddenResponse,
} from "@/lib/ortho-privacy-server";
import { loadOrthoWorkspaceRecord, filterWorkspaceByPrivacy } from "@/lib/ortho-workspace-store";
import {
  buildCasePresentationDeck,
  generateEditablePptxBytes,
  type PresentationMediaAsset,
  type PresentationSessionInput,
} from "@/lib/ortho-case-presentation";
import {
  CLINIC_TIME_ZONE,
  getDocumentForDownload,
  getPatient,
  getSettingsSafe,
  listPatientDocuments,
  listPatientOrthoCases,
  getPool,
  insertAuditRow,
} from "@/lib/db";
import { readFileByKey } from "@/lib/files";
import { imageSize } from "@/lib/imageSize";
import { clinicDateString } from "@/lib/schedule";
import { ageFromBirthDate, ageFromBirthYear } from "@/lib/patient";

export const dynamic = "force-dynamic";

const MAX_EMBEDDED_PHOTOS = 36;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

function detectPngOrJpeg(bytes: Uint8Array): "png" | "jpg" | null {
  if (bytes.byteLength < 8) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpg";
  }
  return null;
}

function extractDocIdFromUrl(url: unknown): number | null {
  if (typeof url !== "string") return null;
  const m = /^\/api\/documents\/([1-9][0-9]*)$/.exec(url);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ patientId: string }> },
) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json(
      { message: "انتهت الجلسة. سجّل الدخول من جديد." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  if (session.role !== "admin" && session.role !== "doctor") return orthoForbiddenResponse();
  const { patientId: rawId } = await context.params;
  const patientId = Number(rawId);
  if (!/^[1-9][0-9]*$/.test(rawId) || !Number.isSafeInteger(patientId) || patientId > 2147483647) {
    return NextResponse.json({ message: "معرّف المريض غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  let body: {
    format?: "pptx" | "pdf" | "classic_pptx_authorize";
    orthoCaseId?: number | null;
    anonymize?: boolean;
    approvedOnly?: boolean;
    excludeInternalNotes?: boolean;
    educationalOnly?: boolean;
    expectedRevision?: number;
    reviewDrafts?: boolean;
    detailedPptx?: boolean;
    lang?: "ar" | "en";
    selectedSlideIds?: string[];
    selectedMediaIds?: string[];
  };
  try {
    body = await readJsonBody(req, 10 * 1024 * 1024);
  } catch (err) {
    const errRes = bodyErrorResponse(err);
    if (errRes) return errRes;
    return NextResponse.json({ message: "بيانات الطلب غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ message: "بيانات الطلب غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if ((body.detailedPptx !== undefined && typeof body.detailedPptx !== "boolean") ||
    (body.reviewDrafts !== undefined && typeof body.reviewDrafts !== "boolean") ||
    (body.approvedOnly !== undefined && typeof body.approvedOnly !== "boolean") ||
    (body.excludeInternalNotes !== undefined && typeof body.excludeInternalNotes !== "boolean") ||
    (body.expectedRevision !== undefined && !Number.isSafeInteger(body.expectedRevision)) ||
    (body.anonymize !== undefined && typeof body.anonymize !== "boolean") ||
    (body.format !== undefined && body.format !== "pdf" && body.format !== "pptx" && body.format !== "classic_pptx_authorize") ||
    (body.selectedSlideIds !== undefined && (!Array.isArray(body.selectedSlideIds) || body.selectedSlideIds.length > 100 ||
      body.selectedSlideIds.some(id => typeof id !== "string" || !id || id.length > 100)))) {
    return NextResponse.json({ message: "خيارات العرض غير صالحة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const hasSelection = Object.prototype.hasOwnProperty.call(body, "selectedMediaIds");
  if (hasSelection && (!Array.isArray(body.selectedMediaIds) || body.selectedMediaIds.length > 1000
    || body.selectedMediaIds.some(id => typeof id !== "string" || !id.trim() || id.length > 200))) {
    return NextResponse.json({ message: "اختيار الصور غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (body.orthoCaseId !== null && (typeof body.orthoCaseId !== "number"
    || !Number.isSafeInteger(body.orthoCaseId) || body.orthoCaseId <= 0 || body.orthoCaseId > 2147483647)) {
    return NextResponse.json({ message: "معرّف حالة التقويم غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  const selectedIds = new Set<number>();
  for (const raw of body.selectedMediaIds ?? []) {
    const match = /^(?:doc-)?([1-9][0-9]*)$/.exec(raw);
    const id = Number(match?.[1]);
    if (!Number.isSafeInteger(id)) {
      return NextResponse.json({ message: "اختيار الصور غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    selectedIds.add(id);
  }
  if (selectedIds.size > MAX_EMBEDDED_PHOTOS) {
    return NextResponse.json({ message: "يتجاوز عدد الصور المحددة الحد المتاح للعرض." }, { status: 422, headers: NO_STORE_HEADERS });
  }
  const classicAuthorize = body.format === "classic_pptx_authorize";
  const format = body.format === "pdf" ? "pdf" : "pptx";
  const teaching = body.educationalOnly === true && body.anonymize === true && body.format === "pptx";
  if (!classicAuthorize && !teaching && (body.anonymize === true || body.educationalOnly !== undefined)) {
    return NextResponse.json({ code: "DEIDENTIFIED_EXPORT_UNAVAILABLE", message: "إخفاء الهوية للعرض التعليمي غير متاح." },
      { status: 422, headers: NO_STORE_HEADERS });
  }
  const lang = body.lang === "en" ? "en" : "ar";
  const orthoCaseId = body.orthoCaseId;

  const evalCreate = await evaluateOrthoPermission(
    session,
    { permission: "presentation.create", section: "reports" },
    { patientId, orthoCaseId },
  );
  if (!evalCreate.allowed || !evalCreate.access) {
    return orthoForbiddenResponse("إنشاء Case Presentation يتطلب صلاحية «إنشاء Case Presentation».", {
      reason: evalCreate.reason,
    });
  }

  const actionPerm = format === "pptx" ? "reports.export" : "reports.print";
  if (!evalCreate.access.permissions[actionPerm]) {
    return orthoForbiddenResponse(
      format === "pptx"
        ? "تصدير ملفات PPTX يتطلب صلاحية «تصدير التقارير»."
        : "طباعة العرض كـ PDF تتطلب صلاحية «طباعة التقارير».",
    );
  }

  const patient = await getPatient(patientId).catch(() => null);
  if (!patient) {
    return NextResponse.json({ message: "ملف المريض غير موجود." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const settings = await getSettingsSafe().catch(() => null);
  const clinicName = settings?.["clinic.name"]?.trim() || SETTING_DEFAULTS["clinic.name"];
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const activeCase = orthoCaseId === null ? null
    : (await listPatientOrthoCases(patientId, today)).find(c => c.id === orthoCaseId);
  if (orthoCaseId !== null && !activeCase) {
    return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  const cases = activeCase ? [activeCase] : [];
  const effectiveCaseId = activeCase?.id ?? orthoCaseId;
  const rawRecord = await loadOrthoWorkspaceRecord(patientId, effectiveCaseId);
  if (body.expectedRevision !== undefined && body.expectedRevision !== rawRecord.revision) {
    return NextResponse.json({ message: "تغيّرت بيانات الحالة. حدّث السجل قبل التصدير." }, { status: 409, headers: NO_STORE_HEADERS });
  }
  const reviewDrafts = body.reviewDrafts === true;
  const saved = rawRecord.orthoCoreCase?.analyses;
  const sources = activeCase && reviewDrafts && Array.isArray(saved) && saved.some(isScannerDraft) &&
    canReadScanner(evalCreate.access) && await canAccessPatient(session, patientId, "canViewXrays")
    ? await scannerDocuments(getPool(), { patientId, caseId: activeCase.id }) : undefined;
  const { filtered } = filterWorkspaceByPrivacy(rawRecord, evalCreate.access, sources?.stages);

  const oc = filtered.orthoCoreCase;
  const doctorName = activeCase?.responsibleDoctorName ?? undefined;

  if (classicAuthorize) {
    const anonymized = body.anonymize === true;
    const approvedOnly = body.approvedOnly === true;
    const excludeInternalNotes = anonymized || body.excludeInternalNotes === true;
    let allowedMediaIds: string[] = [];
    if (!anonymized && selectedIds.size > 0) {
      if (!evalCreate.access.sections.media || !evalCreate.access.permissions["photos.view"] || !evalCreate.access.fields.previousPhotos) {
        return orthoForbiddenResponse();
      }
      if (!activeCase) {
        return NextResponse.json({ message: "حالة التقويم غير موجودة." }, { status: 404, headers: NO_STORE_HEADERS });
      }
      const docs = await listPatientDocuments(patientId);
      const caseImageIds = new Set(
        docs.filter(doc => doc.isImage && !doc.removedAt && doc.orthoCaseId === activeCase.id).map(doc => doc.id),
      );
      allowedMediaIds = [...selectedIds].filter(id => caseImageIds.has(id)).map(id => `doc-${id}`);
    }
    await insertAuditRow(getPool(), {
      action: "ortho.presentation_export",
      entity: "patient",
      entityId: String(patientId),
      entityLabel: `عرض المؤتمر الشامل كلاسيك #${patientId}`,
      details: {
        الصيغة: "classic_conference_pptx",
        إخفاء_الهوية: anonymized,
        المعتمد_فقط: approvedOnly,
        استبعاد_الملاحظات_الداخلية: excludeInternalNotes,
        إصدار_السجل: filtered.revision,
        حالة_التقويم: orthoCaseId,
        عدد_الشرائح_المحددة: body.selectedSlideIds?.length ?? 0,
        عدد_الصور_المصرحة: allowedMediaIds.length,
      },
      actor: session.username,
      actorRole: session.role,
    });
    const clinicNameEn = settings?.["clinic.name"]?.trim() || "Aqlan Orthodontic Center";
    return NextResponse.json(
      {
        authorized: true,
        allowedMediaIds,
        clinicSettings: {
          clinicNameAr: clinicName,
          clinicNameEn,
          allowExternalAi: false,
          requiredViewsT0: [],
          sessionTemplates: [],
        },
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  const rawAdjustments = (evalCreate.access.sections.sessions ? cases : [])
    .flatMap((c) => c.adjustments ?? [])
    .sort((a, b) => a.doneOn.localeCompare(b.doneOn) || a.id - b.id);

  const sessionSummaries: PresentationSessionInput[] = rawAdjustments.map((a, idx) => ({
    id: a.id,
    visitNumber: idx + 1,
    date: a.doneOn,
    phase: a.phase,
    upperWire: a.upperWire,
    lowerWire: a.lowerWire,
    elastics: a.elastics && a.elastics !== "none" ? (a.elasticNote ? `${a.elastics} (${a.elasticNote})` : a.elastics) : null,
    done: a.done,
    clinician: a.recordedBy,
    nextWeeks: a.nextWeeks,
    progressNotes: format === "pptx" && evalCreate.access?.fields.clinicalNotes && evalCreate.access.fields.internalNotes
      ? a.note : undefined,
  }));

  const derivatives = new Map<number, number>();
  for (const item of Array.isArray(oc?.media) ? oc.media : []) {
    if (!item || typeof item !== "object") continue;
    const sourceId = extractDocIdFromUrl(item.originalUrl);
    const editedId = extractDocIdFromUrl(item.derivedUrl);
    if (sourceId && editedId) derivatives.set(sourceId, editedId);
  }

  const mediaAssets: PresentationMediaAsset[] = [];
  const selectedPhotos: Array<{ documentId: number; displayDocumentId: number }> = [];
  const unavailable = () => NextResponse.json({ message: "تعذّر تضمين إحدى الصور المحددة لهذه الحالة." },
    { status: 422, headers: NO_STORE_HEADERS });
  if (selectedIds.size > 0) {
    if (!evalCreate.access.sections.media || !evalCreate.access.permissions["photos.view"] || !evalCreate.access.fields.previousPhotos) return orthoForbiddenResponse();
    if (!activeCase) return unavailable();
    const docs = await listPatientDocuments(patientId);
    const caseImages = new Map(docs
      .filter(doc => doc.isImage && !doc.removedAt && doc.orthoCaseId === activeCase.id)
      .map(doc => [doc.id, doc]));

    for (const id of selectedIds) {
      const doc = caseImages.get(id);
      if (!doc) return unavailable();
      const edited = caseImages.get(derivatives.get(id) ?? 0);
      const displayDocumentId = edited?.parentDocumentId === id ? edited.id : id;
      const dl = await getDocumentForDownload(displayDocumentId);
      if (!dl || dl.document.patientId !== patientId || dl.document.orthoCaseId !== activeCase.id ||
        (displayDocumentId !== id && dl.document.parentDocumentId !== id) ||
        dl.document.removedAt || !dl.document.isImage || !dl.storageKey) return unavailable();
      selectedPhotos.push({ documentId: id, displayDocumentId });
      const buf = await readFileByKey(dl.storageKey);
      if (!buf || (format === "pptx" && buf.byteLength > MAX_PHOTO_BYTES)) return unavailable();
      let embedBuf = buf;
      let ext = detectPngOrJpeg(embedBuf);
      let size = imageSize(embedBuf);
      if (!ext) {
        const { renderSafeImagePreview } = await import("@/lib/image-decode");
        const converted = await renderSafeImagePreview(buf, dl.document.mimeType);
        if (converted.ok) {
          embedBuf = converted.bytes;
          ext = detectPngOrJpeg(embedBuf);
          size = imageSize(embedBuf);
        }
      }
      if (!ext || !size || (format === "pptx" && embedBuf.byteLength > MAX_PHOTO_BYTES)) {
        if (format === "pdf") continue; // Other printable photos remain in the dossier.
        return unavailable();
      }
      const scope = { patientId, caseId: activeCase.id };
      const ceph = verifyMiniCephRaster(scope, doc);
      const frontal = verifyMiniFrontalRaster(scope, doc);
      const facial = verifyMiniFacialRaster(scope, doc);
      const source = ceph ?? frontal ?? facial;
      const original = displayDocumentId === id && source?.width === size.width && source.height === size.height;
      mediaAssets.push({
        docId: id, title: doc.title, bytes: embedBuf, ext, width: size.width, height: size.height,
        stage: source?.stage ?? scannerStage(doc.photoStage), adjustmentId: doc.adjustmentId,
        takenOn: doc.takenOn ?? undefined, derived: displayDocumentId !== id || !!doc.parentDocumentId,
        panoramic: doc.kind === "xray" && ["opg", "panoramic", "panoramic_opg"].includes(doc.photoView ?? ""),
        mode: !original ? undefined : ceph ? "ceph" : frontal ? "frontal" : facial ? facialViewToPhotoMode(facial.view) : undefined,
        initialPhoto: doc.kind === "photo" && ["initial", "start", "T0"].includes(doc.photoStage ?? ""),
      });
    }
  }

  const ageNum = patient.birthDate
    ? ageFromBirthDate(patient.birthDate, today)
    : ageFromBirthYear(patient.birthYear ?? null, today);
  const ageGenderParts: string[] = [];
  if (typeof ageNum === "number" && ageNum > 0) ageGenderParts.push(`${ageNum}y`);
  if (patient.gender && patient.gender !== "unknown") ageGenderParts.push(patient.gender);

  const projected = presentationRecord(filtered, mediaAssets, reviewDrafts);
  const deck = teaching ? teachingPresentation(projected, lang, reviewDrafts, body.selectedSlideIds) : buildCasePresentationDeck({
    clinicName,
    patientName: evalCreate.access.fields.identityFields ? patient.fullName : "",
    patientCode: evalCreate.access.fields.identityFields ? patient.patientNumber ?? "" : "",
    patientAgeGender: evalCreate.access.fields.identityFields ? ageGenderParts.join(" / ") || undefined : undefined,
    doctorName,
    record: projected,
    includeCephOriginal: true, studio: format === "pptx",
    brief: format === "pptx" && body.detailedPptx !== true,
    clinicalNotes: evalCreate.access.fields.clinicalNotes,
    reviewDrafts,
    selectedSlideIds: Array.isArray(body.selectedSlideIds) ? body.selectedSlideIds : undefined,
    lang,
    sessionSummaries, scannerFormats: sources?.formats,
    mediaAssets,
  });

  if (!deck) return NextResponse.json({ message: lang === "ar"
    ? "لا توجد قياسات رقمية مؤهلة ضمن الاختيار. راجع تحديد الصور والشرائح وخيار المسودات."
    : "No eligible measurements. Check image, slide and draft selections." }, { status: 422, headers: NO_STORE_HEADERS });

  // A failed audit aborts the export before any patient data is returned.
  await insertAuditRow(getPool(), {
    action: "ortho.presentation_export",
    entity: "patient",
    entityId: String(patientId),
    entityLabel: `عرض حالة تقويم #${patientId}`,
    details: {
      الصيغة: format,
      إخفاء_الهوية: deck.anonymized,
      نسخة_مراجعة: reviewDrafts,
      إصدار_السجل: filtered.revision,
      عدد_الشرائح: deck.slides.length,
      حالة_التقويم: orthoCaseId,
      عدد_الصور_المحددة: selectedPhotos.length,
    },
    actor: session.username,
    actorRole: session.role,
  });

  if (format === "pdf") {
    const cleanDeck = {
      ...deck,
      slides: deck.slides.map(({ images: _i, ...rest }) => rest),
    };
    return NextResponse.json({ ok: true, deck: cleanDeck, selectedPhotos, selectedPhotoDocumentIds: selectedPhotos.map(p => p.documentId) }, { status: 200, headers: NO_STORE_HEADERS });
  }

  const pptxBytes = generateEditablePptxBytes(deck);
  const safeCode = (evalCreate.access.fields.identityFields ? patient.patientNumber ?? "Case" : "Case").replace(/[^A-Za-z0-9_-]/g, "");
  const fileName = deck.anonymized ? "Ortho-Teaching.pptx" : `AQLAN-Ortho-Case-${safeCode}.pptx`;

  return new NextResponse(Buffer.from(pptxBytes), {
    status: 200,
    headers: {
      ...NO_STORE_HEADERS,
      "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
