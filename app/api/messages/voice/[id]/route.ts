import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { NextResponse } from "next/server";
import { getMessageAttachmentMeta, voiceMessagePayload } from "@/lib/db";
import { isPortalAdminPreview } from "@/lib/portal";
import { requireSessionStrict } from "@/lib/session";
import { requirePortalSession } from "@/lib/portal-server";
import { readPortalSettings } from "@/lib/portal-settings";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/**
 * جسم رسالة صوتية — لطاقم العيادة ومرضاها معًا، كلٌّ بتحقّق وصوله.
 *
 * التحقق عبر البيانات الوصفية قبل قراءة البايتات من القاعدة: الرسالة المباشرة بين
 * زميلين لا يسمعها غيرهما مهما كان دوره، وخيط المريض يسمعه الطاقم جميعًا وصاحبه
 * وحده من جهة البوابة، والمحذوف يُخفى بـ 404 (في العهدة الآمنة للإدارة فقط).
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const messageId = Number(id);
  if (!Number.isInteger(messageId) || messageId <= 0) {
    return NextResponse.json({ message: "رسالة غير صالحة." }, { status: 400 });
  }

  // (TD-04) الهوية قبل قراءة السجل: بلا جلسة بوابة ولا جلسة طاقم ⇒ 401 دون أن
  // يُقرأ السجل من القاعدة — فلا يكشف المجهول وجود رسالةٍ برقمها ولا يُحمِّل الخادم جسمها.
  const portal = await requirePortalSession();
  const session =
    !portal || isPortalAdminPreview(portal) ? await requireSessionStrict() : null;
  if (!portal && !session) {
    return NextResponse.json({ message: "سجّل الدخول لسماع الرسالة." }, { status: 401 });
  }

  if (!portal && session && !(await hasLiveStaffRolePermission(session, "canUseMessages"))) {
    return staffRolePermissionDenied(session.role, "canUseMessages");
  }

  const meta = await getMessageAttachmentMeta(messageId, "voice");
  if (!meta) {
    return NextResponse.json({ message: "الرسالة الصوتية غير موجودة." }, { status: 404 });
  }

  const belongsToPortalPatient =
    portal !== null &&
    (meta.senderPatientId === portal.patientId ||
      meta.recipientPatientId === portal.patientId);

  if (portal && (belongsToPortalPatient || !session)) {
    if (!belongsToPortalPatient) {
      return NextResponse.json({ message: "لا يمكنك سماع هذه الرسالة." }, { status: 403 });
    }
    const settings = await readPortalSettings();
    if (!settings.showMessages) {
      return NextResponse.json(
        { message: "قسم المراسلة غير متاح حاليًا في إعدادات بوابة المريض." },
        { status: 403 },
      );
    }
    if (meta.isDeleted) {
      return NextResponse.json({ message: "الرسالة الصوتية غير موجودة." }, { status: 404 });
    }
    const payload = await voiceMessagePayload(messageId);
    if (!payload) {
      return NextResponse.json({ message: "الرسالة الصوتية غير موجودة." }, { status: 404 });
    }
    return audioResponse(payload.mime, payload.data);
  }

  if (!session) {
    return NextResponse.json({ message: "سجّل الدخول لسماع الرسالة." }, { status: 401 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canUseMessages"))) {
    return staffRolePermissionDenied(session.role, "canUseMessages");
  }


  if (meta.senderType === "user" && meta.recipientType === "user") {
    const participant = meta.senderUserId === session.userId
      || meta.recipientUserId === session.userId;
    if (!participant) {
      return NextResponse.json(
        { message: "هذه رسالة خاصة بين زميلين." },
        { status: 403 },
      );
    }
  }

  const patientId = meta.recipientPatientId ?? meta.senderPatientId;
  if (patientId && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json(
      { message: "غير مصرّح لك بسماع رسائل هذا المريض." },
      { status: 403 },
    );
  }

  if (meta.isDeleted) {
    return NextResponse.json({ message: "الرسالة الصوتية غير موجودة." }, { status: 404 });
  }

  const payload = await voiceMessagePayload(messageId);
  if (!payload) {
    return NextResponse.json({ message: "الرسالة الصوتية غير موجودة." }, { status: 404 });
  }

  return audioResponse(payload.mime, payload.data);
}

function audioResponse(mime: string, base64: string): NextResponse {
  const buffer = Buffer.from(base64, "base64");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": mime,
      "Content-Length": String(buffer.byteLength),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    },
  });
}
