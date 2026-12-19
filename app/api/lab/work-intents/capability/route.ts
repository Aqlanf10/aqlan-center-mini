import { NextResponse } from "next/server";
import { getPool, type DbClient } from "@/lib/db";
import { requireSession, revalidateSessionInTransaction } from "@/lib/session";
import { labWorkIntentSupported } from "@/lib/lab-work-intent-db";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const json = (body: { supported: boolean; message?: string }, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });
const unauthenticated = () => json({ supported: false, message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);

/** Read-only feature detection. A missing migration never triggers schema installation. */
export async function GET() {
  let client: DbClient | undefined;
  let discardClient = false;
  const rollback = async () => {
    if (!client) return;
    try {
      await client.query("ROLLBACK");
    } catch (error) {
      discardClient = true;
      throw error;
    }
  };
  try {
    const session = await requireSession();
    if (!session) return unauthenticated();
    if (!["admin", "doctor"].includes(session.role)) {
      return json({ supported: false, message: "هذه العملية للطبيب أو المدير." }, 403);
    }
    if (!(await hasLiveStaffRolePermission(session, "canViewLabOrders"))) {
      return staffRolePermissionDenied(session.role, "canViewLabOrders");
    }
    client = await getPool().connect();
    await client.query("BEGIN");
    const active = await revalidateSessionInTransaction(session, client);
    const response = !active
      ? unauthenticated()
      : !["admin", "doctor"].includes(active.role)
        ? json({ supported: false, message: "هذه العملية للطبيب أو المدير." }, 403)
        : json({ supported: await labWorkIntentSupported(client) });
    await rollback();
    return response;
  } catch {
    if (!discardClient) await rollback().catch(() => {});
    return json({ supported: false, message: "تعذّر التحقق من إتاحة أعمال المختبر. أعد المحاولة." }, 503);
  } finally {
    if (discardClient) client?.release(true);
    else client?.release();
  }
}
