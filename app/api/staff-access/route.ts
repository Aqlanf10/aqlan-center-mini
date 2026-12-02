import { requireSession } from "@/lib/session";
import { refuseStaffAccess } from "@/lib/staff-access-error";
import { staffAccessAvailability, staffAccessDirectory } from "@/lib/staff-access-store";
import { staffJson, staffError } from "./http";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try {
    const session = await requireSession();
    if (!session) refuseStaffAccess("session-expired");
    const params = new URL(request.url).searchParams;
    if (params.get("view") === "availability") return staffJson(await staffAccessAvailability(session));
    const offset = params.get("offset") ?? "0";
    const query = (params.get("q") ?? "").trim();
    if (!/^\d{1,8}$/.test(offset) || query.length > 100) refuseStaffAccess("invalid-edit");
    return staffJson(await staffAccessDirectory(session, query, Number(offset)));
  } catch (error) {
    return staffError(error);
  }
}
