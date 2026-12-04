import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { reorderAiProviders } from "@/lib/ai-providers/registry";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إعادة ترتيب الأولويات للمدير وحده." }, { status: 403 });
  }

  let body: unknown = null;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const { orderedIds } = (body ?? {}) as { orderedIds?: string[] };
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return NextResponse.json({ message: "قائمة المعرفات مطلوبة." }, { status: 400 });
  }
  if (orderedIds.some((id) => typeof id !== "string" || !/^[a-z0-9_-]{2,50}$/i.test(id))
    || new Set(orderedIds).size !== orderedIds.length) {
    return NextResponse.json({ message: "قائمة معرفات المزودين غير صالحة أو تحتوي على تكرار." }, { status: 400 });
  }

  try {
    await reorderAiProviders(orderedIds, session.username);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { message: "تعذّر حفظ الترتيب." },
      { status: 500 },
    );
  }
}
