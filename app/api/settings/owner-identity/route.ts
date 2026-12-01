import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  buildOwnerIdentityStatusPayload,
  linkVerifiedOwnerClinicianProfile,
  redeemOwnerIdentityCode,
} from "@/lib/owner-proof-runtime";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

function unauthorized() {
  return NextResponse.json(
    { message: "انتهت الجلسة. سجّل الدخول من جديد." },
    { status: 401, headers: NO_STORE_HEADERS },
  );
}

function forbiddenRole() {
  return NextResponse.json(
    { message: "ربط هوية المالك متاح لحساب الإدارة أو الطبيب المصرّح له فقط." },
    { status: 403, headers: NO_STORE_HEADERS },
  );
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  const payload = await buildOwnerIdentityStatusPayload(session);
  if (!payload) return unauthorized();

  return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json(
      { message: "طلب غير صالح." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const source =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};

  if (source.action === "link_clinician") {
    const linked = await linkVerifiedOwnerClinicianProfile(session, {
      partyId: source.partyId,
      createDoctorName: source.createDoctorName,
    });
    if (!linked.ok) {
      return NextResponse.json(
        { message: linked.message },
        { status: linked.status, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(linked.payload, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  }

  const result = await redeemOwnerIdentityCode(session, source.code);
  if (!result.ok) {
    return NextResponse.json(
      { message: result.message },
      { status: result.status, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(result.payload, {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}
