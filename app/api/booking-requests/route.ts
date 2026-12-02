import { ensureSchema, getPool, listBookingRequests } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { StaffAccessError } from "@/lib/staff-access-error";
import { bookingRequestAccess } from "@/lib/staff-booking-requests";
import { withTransaction } from "@/lib/transactions";
import { privateReply, requireBookingRequestAccess } from "./access";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return privateReply({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!bookingRequestAccess(session.role, session.staffAccessOverrides).view) {
    return privateReply({ message: "لا تملك صلاحية عرض طلبات الحجز." }, 403);
  }
  const query = new URL(request.url).searchParams;
  const status = query.get("status") ?? "new";
  if (status !== "new" && status !== "confirmed" && status !== "rejected") {
    return privateReply({ message: "حالة غير معروفة." }, 400);
  }
  try {
    await ensureSchema();
    return await withTransaction(getPool(), async (client) => {
      const access = await requireBookingRequestAccess(session, client, "view");
      const requests = await listBookingRequests(status, client);
      return privateReply(query.get("view") === "workspace" ? { requests, access } : requests);
    });
  } catch (error) {
    if (error instanceof StaffAccessError) return privateReply({ message: error.message }, error.status);
    return privateReply({ message: "تعذّر تحميل الطلبات." }, 500);
  }
}
