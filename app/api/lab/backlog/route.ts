import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getPool } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { taskAccess } from "@/lib/staff-access-tasks";
import { labBacklogVisible } from "@/lib/staff-access-lab";
import { parseLabBacklogQuery } from "@/lib/lab-backlog";
import { readLabBacklog } from "@/lib/lab-backlog-db";

export const dynamic = "force-dynamic";
const json = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!labBacklogVisible(session)) return json({ message: "قائمة متابعة المعمل الشاملة للإدارة فقط." }, 403);
  const input = parseLabBacklogQuery(new URL(request.url).searchParams);
  if (!input) return json({ message: "مرشح أو صفحة غير صالحين." }, 400);
  try {
    const snapshot = await readLabBacklog(getPool(), input, CLINIC_TIME_ZONE, session);
    const current = await requireSession();
    if (!current || current.userId !== session.userId || current.username !== session.username || !labBacklogVisible(current)) {
      return json({ message: "تغيّرت الجلسة؛ أعد تسجيل الدخول." }, 401);
    }
    if (!taskAccess(current).view) {
      return json({ ...snapshot, items: snapshot.items.map(item => ({ ...item, tasks: [], visibleTaskCount: 0 })) });
    }
    return json(snapshot);
  } catch {
    return json({ message: "تعذّر التحقق من التراكيب المفتوحة. الأعداد غير معروفة؛ أعد المحاولة." }, 503);
  }
}
