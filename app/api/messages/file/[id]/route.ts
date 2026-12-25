import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { NextResponse } from "next/server";
import { fileMessagePayload, getMessageAttachmentMeta } from "@/lib/db";
import { isPortalAdminPreview } from "@/lib/portal";
import { requireSessionStrict } from "@/lib/session";
import { requirePortalSession } from "@/lib/portal-server";
import { readPortalSettings } from "@/lib/portal-settings";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/**
 * جسم مرفق رسالة — لطاقم العيادة ومرضاها معًا، كلٌّ بتحقّق وصوله.
 *
 * نفس أسوار جسم الصوت: التحقق عبر البيانات الوصفية قبل قراءة بايتات المرفق من
 * القاعدة، والمرفق الخاص بين زميلين لا يصل لثالث، ومرفق خيط المريض للطاقم جميعًا
 * وصاحبه وحده من البوابة، والمحذوف يُخفى بـ 404 (في العهدة الآمنة للإدارة فقط).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const messageId = Number(id);
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return NextResponse.json({ message: "مرفق غير صالح." }, { status: 400 });
  }

  // (TD-04) الهوية قبل قراءة السجل: بلا جلسة بوابة ولا جلسة طاقم ⇒ 401 دون أن
  // يُقرأ السجل من القاعدة — فلا يكشف المجهول وجود رسالةٍ برقمها ولا يُحمِّل الخادم جسمها.
  const portal = await requirePortalSession();
  const session =
    !portal || isPortalAdminPreview(portal) ? await requireSessionStrict() : null;
  if (!portal && !session) {
    return NextResponse.json({ message: "سجّل الدخول للوصول إلى الملف." }, { status: 401 });
  }

  if (!portal && session && !(await hasLiveStaffRolePermission(session, "canUseMessages"))) {
    return staffRolePermissionDenied(session.role, "canUseMessages");
  }

  const meta = await getMessageAttachmentMeta(messageId, "file");
  if (!meta) {
    return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404 });
  }

  const belongsToPortalPatient =
    portal !== null &&
    (meta.senderPatientId === portal.patientId ||
      meta.recipientPatientId === portal.patientId);

  if (portal && (belongsToPortalPatient || !session)) {
    if (!belongsToPortalPatient) {
      return NextResponse.json({ message: "لا يمكنك الوصول إلى هذا الملف." }, { status: 403 });
    }
    const settings = await readPortalSettings();
    if (!settings.showMessages) {
      return NextResponse.json(
        { message: "قسم المراسلة غير متاح حاليًا في إعدادات بوابة المريض." },
        { status: 403 },
      );
    }
    if (meta.isDeleted) {
      return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404 });
    }
    const payload = await fileMessagePayload(messageId);
    if (!payload) {
      return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404 });
    }
    return fileResponse(payload.mime, payload.data, payload.name);
  }

  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول للوصول إلى الملف." }, { status: 401 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseMessages"))) {
    return staffRolePermissionDenied(session.role, "canUseMessages");
  }


  if (meta.senderType === "user" && meta.recipientType === "user") {
    const participant = meta.senderUserId === session.userId
      || meta.recipientUserId === session.userId;
    if (!participant) {
      return NextResponse.json(
        { message: "هذا مرفق رسالة خاصة بين زميلين." },
        { status: 403 },
      );
    }
  }

  const patientId = meta.recipientPatientId ?? meta.senderPatientId;
  if (patientId && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بالوصول إلى مرفقات هذا المريض." },
      { status: 403 },
    );
  }

  if (meta.isDeleted) {
    return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404 });
  }

  const payload = await fileMessagePayload(messageId);
  if (!payload) {
    return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404 });
  }

  return fileResponse(payload.mime, payload.data, payload.name);
}

function fileResponse(mime: string, base64: string, name: string | null): NextResponse {
  const buffer = Buffer.from(base64, "base64");
  const isImage = mime.startsWith("image/");
  // الاسم في الرأس يُرمَّز UTF-8 الممتد فتصل الأسماء العربية سليمة، ولا يدخل
  // الرأس أي محرف تحكم — sanitizeFileName كفلت ذلك عند الإدراج.
  const encodedName = encodeURIComponent(name ?? "attachment");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(buffer.byteLength),
      "Content-Disposition": `${isImage ? "inline" : "attachment"}; filename*=UTF-8''${encodedName}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    },
  });
}
