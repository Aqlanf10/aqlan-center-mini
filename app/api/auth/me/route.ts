import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "غير مسجل الدخول." }, { status: 401 });
  }

  const user = await findUserByUsername(session.username).catch(() => null);

  return NextResponse.json({
    mayManageStaffAccess: process.env.STAFF_VERIFIED_OWNER_ACCOUNT_KEY
      ? await (await import("@/lib/staff-access-store")).staffAccessAvailability(session).then(result => result.available).catch(() => false)
      : false,
    username: session.username,
    displayName: user?.displayName ?? session.username,
    role: session.role,
    staffAccessOverrides: session.staffAccessOverrides,
    /* صلاحيات الوكيل المساعد: هوية الطبيب الكاملة للتطبيق — التخصص والفرع
       والجهة المرتبطة والصلاحيات وإعدادات العمولة، فيقرر الواجهة ما تعرضه. */
    id: user?.id,
    specialty: user?.specialty,
    branch: user?.branch,
    doctorPartyId: user?.partyId ?? null,
    permissions: user?.permissions,
    commissionConfig: user?.commissionConfig,
  });
}
