import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getDocumentForDownload, recordAudit, removeDocument } from "@/lib/db";
import { readFileByKey } from "@/lib/files";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";

export const dynamic = "force-dynamic";

/**
 * تنزيل مستند — بجلسةٍ لا برابطٍ عام.
 *
 * أشعةُ المريض بياناتٌ طبية. ولو خرجت من رابطٍ ثابتٍ مفتوح لصارت مقروءةً لكل من
 * وصل إليه: أُرسل في محادثة، أو بقي في سجل متصفّح، أو فُهرس. فيمرّ كل تنزيل من
 * هنا: جلسةٌ صالحة أولًا، ثم يُقرأ الملف من القرص بمفتاحٍ لا يخرج إلى المتصفّح
 * أصلًا — المتصفّح يعرف رقم المستند فقط.
 */

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const idFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

// Cache policy applies to metadata-bearing errors as well as successful media.
const downloadError = (message: string, status: number) =>
  NextResponse.json({ message }, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return downloadError("انتهت الجلسة. سجّل الدخول من جديد.", 401);
  if (session.role === "reception") return downloadError("يمكن للاستقبال رفع المستندات الخارجية فقط.", 403);

  const id = await idFrom(context);
  if (!id) return downloadError("رقم المستند غير صالح.", 400);

  try {
    const found = await getDocumentForDownload(id);
    if (!found) return downloadError("المستند غير موجود.", 404);
    if (!(await canAccessPatient(session, found.document.patientId, "canViewXrays"))) {
      return downloadError("غير مصرّح لك بعرض هذا المستند.", 403);
    }
    if (found.document.removedAt && !isAdmin(session.role)) {
      return downloadError("المستند مخفيّ.", 404);
    }

    const bytes = await readFileByKey(found.storageKey);
    if (!bytes) {
      // الصف موجود والملف مفقود: عطلٌ في التخزين لا في الطلب — ويُقال صراحةً بدل
      // صفحةٍ فارغة تجعل الطبيب يظنّ أن الأشعة لم تُرفع أصلًا.
      return downloadError("وصف المستند موجود وملفّه مفقود من التخزين. راجع القرص الملحق.", 410);
    }

    const download = new URL(request.url).searchParams.get("download") === "1";
    const name = encodeURIComponent(found.document.title);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": found.document.mimeType,
        "Content-Length": String(bytes.length),
        // `inline` ليُعرض في الشاشة، و`attachment` حين يُطلب التنزيل صراحةً.
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
        // لا تخزين وسيط: بياناتٌ طبية لا تُترك في ذاكرة وسيطٍ مشترك.
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return downloadError("تعذّر فتح المستند.", 500);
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
