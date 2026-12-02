import { readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";
import { refuseStaffAccess } from "@/lib/staff-access-error";
import { requireStaffAccessEditor, staffReceptionAccessHistory, staffAccessTarget, updateStaffAccess } from "@/lib/staff-access-store";
import { staffJson, staffError } from "../http";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
async function subject(context: Context) {
  const session = await requireSession();
  if (!session) refuseStaffAccess("session-expired");
  await requireStaffAccessEditor(session);
  const { id } = await context.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) refuseStaffAccess("missing-target");
  return { session, id: Number(id) };
}
export async function GET(request: Request, context: Context) {
  try {
    const { session, id } = await subject(context);
    if (new URL(request.url).searchParams.get("view") === "audit") {
      return staffJson(await staffReceptionAccessHistory(session, id));
    }
    return staffJson(await staffAccessTarget(session, id));
  } catch (error) {
    return staffError(error);
  }
}
export async function PATCH(request: Request, context: Context) {
  try {
    const { session, id } = await subject(context);
    const body = await readJsonBody(request, 16384);
    return staffJson(await updateStaffAccess(session, id, body));
  } catch (error) {
    return staffError(error);
  }
}
