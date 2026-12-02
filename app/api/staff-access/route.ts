import { NextResponse } from "next/server";
import { listUsers } from "@/lib/db";
import { evaluateOwnerAuthorityForSession } from "@/lib/owner-proof-runtime";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
export async function GET() {
  try {
    const session = await requireSession();
    if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers });
    const owner = await evaluateOwnerAuthorityForSession(session);
    if (!owner.isVerifiedOwner || owner.boundOwnerUserId !== session.userId) {
      return NextResponse.json({ message: "هذه اللوحة للمالك الموثّق." }, { status: 403, headers });
    }
    const staff = (await listUsers()).filter((user) => user.id !== session.userId && user.isActive)
      .map(({ id, username, displayName, role }) => ({ id, username, displayName, role }));
    return NextResponse.json({ staff }, { headers });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل قائمة الموظفين." }, { status: 503, headers });
  }
}
