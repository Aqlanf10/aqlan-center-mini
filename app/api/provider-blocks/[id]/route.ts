import { NextResponse } from "next/server";
import { schedulingKeys as key } from "@/lib/staff-access-clinical-full";
import { schedulingAllowed, schedulingError } from "@/lib/staff-scheduling";
import { staffProviderBlockCancel } from "@/lib/staff-provider-blocks";
import { clinicDenied } from "@/lib/staff-clinic-authority";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  if (!schedulingAllowed(session, key.manageBlocks)) return clinicDenied();
  try {
    return NextResponse.json(await staffProviderBlockCancel(session, (await context.params).id));
  } catch (error) {
    return schedulingError(error, "تعذّر إلغاء الحجب. أعد المحاولة.");
  }
}
