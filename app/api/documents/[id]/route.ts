import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getDocumentForDownload, recordAudit, removeDocument, updateDocumentClassification } from "@/lib/db";
import { readFileByKey } from "@/lib/files";
import { imageSize } from "@/lib/imageSize";
import { needsBrowserPreviewMime, renderImageThumbnail, renderSafeImagePreview } from "@/lib/image-decode";
import { isAdmin } from "@/lib/roles";
import { isDocumentKind } from "@/lib/storage";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { evaluateOrthoPermission } from "@/lib/ortho-privacy-server";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

/**
 * تنزيل مستند — بجلسةٍ لا برابطٍ عام.
 *
 * أشعةُ المريض بياناتٌ طبية. ولو خرجت من رابطٍ ثابتٍ مفتوح لصارت مقروءةً لكل من
 * وصل إليه: أُرسل في محادثة، أو بقي في سجل متصفّح، أو فُهرس. فيمرّ كل تنزيل من
 * هنا: جلسةٌ صالحة أولًا، ثم يُقرأ الملف من القرص بمفتاحٍ لا يخرج إلى المتصفّح
 * أصلًا — المتصفّح يعرف رقم المستند فقط.
 */

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_PHOTO_STAGES = new Set(["initial", "progress", "debond", "retention"]);

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role === "reception") return NextResponse.json(
    { message: "يمكن للاستقبال رفع المستندات الخارجية فقط." },
    { status: 403, headers: NO_STORE },
  );

  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم المستند غير صالح." }, { status: 400 });

  try {
    const found = await getDocumentForDownload(id);
    if (!found) return NextResponse.json({ message: "المستند غير موجود." }, { status: 404 });
    if (!(await canAccessPatient(session, found.document.patientId, "canViewXrays"))) {
      return NextResponse.json({ message: "غير مصرّح لك بعرض هذا المستند." }, { status: 403, headers: NO_STORE });
    }
    if (found.document.removedAt && !isAdmin(session.role)) {
      return NextResponse.json({ message: "المستند مخفيّ." }, { status: 404 });
    }

    const bytes = await readFileByKey(found.storageKey);
    if (!bytes) {
      // الصف موجود والملف مفقود: عطلٌ في التخزين لا في الطلب — ويُقال صراحةً بدل
      // صفحةٍ فارغة تجعل الطبيب يظنّ أن الأشعة لم تُرفع أصلًا.
      return NextResponse.json(
        { message: "وصف المستند موجود وملفّه مفقود من التخزين. راجع القرص الملحق." },
        { status: 410 },
      );
    }

    const url = new URL(request.url);
    const download = url.searchParams.get("download") === "1";
    const variant = url.searchParams.get("variant");
    const wantPreview = !download && variant === "preview";
    const wantThumb = !download && variant === "thumb";
    let responseBytes = bytes;
    let responseMime = found.document.mimeType;
    let variantHeader: "original" | "preview" | "thumb" = "original";

    // مصغّرة WebP خفيفة لشبكات المعرض فقط (?variant=thumb) دون المساس بالملف
    // التشخيصي الأصلي المخزّن أو أبعاده أو بصمته.
    if (wantThumb && found.document.mimeType.toLowerCase().startsWith("image/")) {
      const rawWidth = url.searchParams.get("w");
      const requestedWidth = rawWidth !== null ? Number(rawWidth) : 360;
      const thumb = await renderImageThumbnail(
        bytes,
        found.document.mimeType,
        Number.isFinite(requestedWidth) ? requestedWidth : 360,
      );
      if (thumb) {
        responseBytes = thumb.bytes;
        responseMime = thumb.mimeType;
        variantHeader = "thumb";
      }
    } else if (wantPreview && needsBrowserPreviewMime(found.document.mimeType)) {
      // فصل صورة المعاينة عن المصدر التشخيصي الأصلي: الأصل يبقى كما هو بلا تعديل،
      // وتُولَّد معاينة PNG آمنة فقط عند طلب ?variant=preview لصيغ BMP/TIFF/HEIC/HEIF.
      const preview = await renderSafeImagePreview(bytes, found.document.mimeType);
      if (preview.ok) {
        responseBytes = preview.bytes;
        responseMime = preview.mimeType;
        variantHeader = "preview";
      }
    }

    const name = encodeURIComponent(found.document.title);
    return new NextResponse(new Uint8Array(responseBytes), {
      headers: {
        "Content-Type": responseMime,
        "Content-Length": String(responseBytes.length),
        // `inline` ليُعرض في الشاشة، و`attachment` حين يُطلب التنزيل صراحةً.
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
        // لا تخزين وسيط: بياناتٌ طبية لا تُترك في ذاكرة وسيطٍ مشترك.
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Document-Variant": variantHeader,
      },
    });
  } catch {
    return NextResponse.json({ message: "تعذّر فتح المستند." }, { status: 500 });
  }
}

/**
 * ربط وتصنيف مرفق موجود مسبقًا (نفس document ID والملف الأصلي دون إعادة رفع أو تكرار تخزين).
 * لا يُخمّن نوع الأشعة أو مرحلة العلاج؛ يقبل فقط ما يحدّده الطبيب أو المدير صراحةً،
 * ويرفض تعديل أو نقل أي أصل مرتبط بتحليل سيفالو أو تحليل وجه سابق أو بحالة تقويم أخرى.
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (session.role !== "admin" && session.role !== "doctor") {
    return NextResponse.json({ message: "ربط وتصنيف المرفقات للطبيب والمدير فقط." }, { status: 403, headers: NO_STORE });
  }
  if (session.role === "admin" && !(await hasLiveStaffRolePermission(session, "canEditPatient"))) {
    return staffRolePermissionDenied(session.role, "canEditPatient");
  }

  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم المستند غير صالح." }, { status: 400, headers: NO_STORE });

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE });
  }
  const source = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

  try {
    const found = await getDocumentForDownload(id);
    if (!found) return NextResponse.json({ message: "المستند غير موجود." }, { status: 404, headers: NO_STORE });
    if (!(await canAccessPatient(session, found.document.patientId, "canViewXrays"))
      || !(await canAccessPatient(session, found.document.patientId, "canUploadXrays"))) {
      return NextResponse.json({ message: "غير مصرّح لك بتصنيف أو ربط مستندات هذا المريض." }, { status: 403, headers: NO_STORE });
    }

    let orthoCaseId: number | null | undefined = undefined;
    if ("orthoCaseId" in source) {
      if (source.orthoCaseId === null || source.orthoCaseId === "") {
        orthoCaseId = null;
      } else {
        const parsed = Number(source.orthoCaseId);
        if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
          return NextResponse.json({ message: "رقم حالة التقويم غير صالح." }, { status: 400, headers: NO_STORE });
        }
        orthoCaseId = parsed;
      }
    }

    const existingOrthoCaseId =
      typeof found.document.orthoCaseId === "number" &&
      Number.isSafeInteger(found.document.orthoCaseId) &&
      found.document.orthoCaseId > 0
        ? found.document.orthoCaseId
        : null;

    const casesToAuthorize: number[] = [];
    if (existingOrthoCaseId !== null) {
      casesToAuthorize.push(existingOrthoCaseId);
    }
    if (orthoCaseId !== undefined && orthoCaseId !== null && orthoCaseId !== existingOrthoCaseId) {
      casesToAuthorize.push(orthoCaseId);
    }

    for (const caseIdToCheck of casesToAuthorize) {
      const orthoPerm = await evaluateOrthoPermission(
        session,
        { anyOfPermissions: ["photos.upload", "photos.edit", "records.edit"] },
        { patientId: found.document.patientId, orthoCaseId: caseIdToCheck },
      );
      if (!orthoPerm.allowed) {
        return NextResponse.json(
          { message: "لا تملك صلاحية تعديل أو ربط الصور بهذه الحالة في وحدة التقويم." },
          { status: 403, headers: NO_STORE },
        );
      }
    }

    let kind: ReturnType<typeof isDocumentKind> extends boolean ? "xray" | "photo" | "report" | "consent" | "other" | undefined : never;
    if ("kind" in source) {
      if (!isDocumentKind(source.kind)) {
        return NextResponse.json({ message: "تصنيف المستند غير صالح." }, { status: 400, headers: NO_STORE });
      }
      kind = source.kind;
    }

    let photoStage: string | null | undefined = undefined;
    if ("photoStage" in source) {
      if (source.photoStage === null || source.photoStage === "") {
        photoStage = null;
      } else if (typeof source.photoStage === "string" && ALLOWED_PHOTO_STAGES.has(source.photoStage)) {
        photoStage = source.photoStage;
      } else {
        return NextResponse.json({ message: "مرحلة العلاج غير صالحة." }, { status: 400, headers: NO_STORE });
      }
    }

    let photoView: string | null | undefined = undefined;
    if ("photoView" in source) {
      if (source.photoView === null || source.photoView === "") {
        photoView = null;
      } else if (typeof source.photoView === "string" && /^[a-z_]{3,30}$/.test(source.photoView)) {
        photoView = source.photoView;
      } else {
        return NextResponse.json({ message: "نوع اللقطة أو الأشعة غير صالح." }, { status: 400, headers: NO_STORE });
      }
    }

    const title = typeof source.title === "string" && source.title.trim() ? source.title.trim().slice(0, 120) : undefined;
    let takenOn: string | null | undefined = undefined;
    if ("takenOn" in source) {
      if (source.takenOn === null || source.takenOn === "") takenOn = null;
      else if (typeof source.takenOn === "string" && DATE_PATTERN.test(source.takenOn)) takenOn = source.takenOn;
      else return NextResponse.json({ message: "تاريخ الالتقاط غير صالح." }, { status: 400, headers: NO_STORE });
    }
    const note = "note" in source
      ? (typeof source.note === "string" && source.note.trim() ? source.note.trim().slice(0, 300) : null)
      : undefined;

    // Non-destructive dimension backfill for legacy/ortho uploads missing width/height so Ceph/Facial verify cleanly.
    let backfillWidth: number | null = null;
    let backfillHeight: number | null = null;
    if (
      (found.document.width === null || found.document.height === null) &&
      found.document.mimeType.startsWith("image/")
    ) {
      const bytes = await readFileByKey(found.storageKey).catch(() => null);
      if (bytes) {
        const dims = imageSize(bytes);
        if (dims) {
          backfillWidth = dims.width;
          backfillHeight = dims.height;
        }
      }
    }

    const updated = await updateDocumentClassification({
      id,
      orthoCaseId,
      kind,
      photoStage,
      photoView,
      title,
      takenOn,
      note,
      backfillWidth,
      backfillHeight,
      audit: {
        actor: session.username,
        actorRole: session.role,
      },
    });
    if (!updated.ok) {
      return NextResponse.json({ message: updated.message }, { status: updated.status, headers: NO_STORE });
    }

    return NextResponse.json(updated.document, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ message: "تعذّر تحديث ربط أو تصنيف المستند." }, { status: 500, headers: NO_STORE });
  }
}

/** إخفاء مستند — للمدير وحده، وبسببٍ مكتوب. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إخفاء المستندات للمدير وحده." }, { status: 403 });
  }
  const id = await idFrom(context);
  if (!id) return NextResponse.json({ message: "رقم المستند غير صالح." }, { status: 400 });

  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const note = typeof (body as Record<string, unknown>)?.note === "string"
    ? String((body as Record<string, unknown>).note) : "";

  try {
    const found = await getDocumentForDownload(id);
    const result = await removeDocument({ id, actor: session.username, note });
    if (!result.ok) return NextResponse.json({ message: result.message }, { status: 409 });
    void recordAudit({
      action: "document.remove",
      entity: "patient_documents",
      entityId: id,
      entityLabel: found?.document.title ?? null,
      details: { السبب: note.trim().slice(0, 200) },
      actor: session.username,
      actorRole: session.role,
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ message: "تعذّر إخفاء المستند." }, { status: 500 });
  }
}
