import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  executeOwnerSelfClinicianBinding,
  getOwnerSelfClinicianBindingStatus,
  OwnerSelfClinicianBindingError,
} from "@/lib/owner-self-clinician-binding";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

function unauthorized() {
  return NextResponse.json(
    { code: "unauthorized", message: "انتهت الجلسة. سجّل الدخول من جديد." },
    { status: 401, headers: NO_STORE_HEADERS },
  );
}

function forbiddenRole() {
  return NextResponse.json(
    {
      code: "verified_owner_required",
      message: "ربط حساب المالك بملفه كطبيب محصور بحساب المالك الموثّق فقط.",
    },
    { status: 403, headers: NO_STORE_HEADERS },
  );
}

function mapError(error: unknown) {
  if (error instanceof OwnerSelfClinicianBindingError) {
    return NextResponse.json(
      { code: error.code, message: error.message },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(
    { code: "owner_binding_failed", message: "تعذّر تنفيذ عملية ربط هوية المالك. حاول مجددًا." },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") return forbiddenRole();

  try {
    const payload = await getOwnerSelfClinicianBindingStatus(session);
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
    return mapError(error);
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") return forbiddenRole();

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json(
      { code: "invalid_body", message: "طلب غير صالح." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await executeOwnerSelfClinicianBinding(session, body, "bind");
    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
    return mapError(error);
  }
}

export async function DELETE(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") return forbiddenRole();

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json(
      { code: "invalid_body", message: "طلب غير صالح." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await executeOwnerSelfClinicianBinding(session, body, "unbind");
    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS });
  } catch (error) {
    return mapError(error);
  }
}
