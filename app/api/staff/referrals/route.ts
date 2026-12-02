import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { readReferralDesk, referralError, referralHeaders } from "@/lib/staff-referral-authority";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session)
    return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401, headers: referralHeaders });
  try {
    const result = await readReferralDesk(
      session,
      new URL(request.url).searchParams.get("patientNumber") ?? "",
    );
    return NextResponse.json(result, { headers: referralHeaders });
  } catch (error) {
    return referralError(error);
  }
}
