import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { schedulingKeys as key } from "@/lib/staff-access-clinical-full";
import { schedulingAllowed, schedulingError } from "@/lib/staff-scheduling";
import { readStaffProviderBlocks, staffProviderBlockCreate } from "@/lib/staff-provider-blocks";
import { clinicDenied } from "@/lib/staff-clinic-authority";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const unauthorized = () => NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (!schedulingAllowed(session, key.blocks)) return clinicDenied();
  const params = new URL(request.url).searchParams;
  try {
    return NextResponse.json(await readStaffProviderBlocks(session, params.get("providerId"), params.get("date")), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return schedulingError(error, "تعذّر تحميل الحجب.");
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (!schedulingAllowed(session, key.manageBlocks)) return clinicDenied();
  let body: Record<string, unknown>;
  try {
    body = await readJsonBody<Record<string, unknown>>(request, JSON_BODY_LIMIT_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  try {
    return NextResponse.json(await staffProviderBlockCreate(session, body), { status: 201 });
  } catch (error) {
    return schedulingError(error, "تعذّر حفظ الحجب. أعد المحاولة.");
  }
}
