import { NextResponse } from "next/server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import {
  appendFollowupCoverage,
  FollowupCoverageError,
  readFollowupCoverage,
  readFollowupCoverageCommandStatus,
} from "@/lib/ortho-followup-coverage-db";
import { NO_STORE_HEADERS } from "@/lib/ortho-privacy-server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const jsonError = (
  message: string,
  status: number,
  code?: string,
  rejection?: FollowupCoverageError["rejection"],
) =>
  NextResponse.json(
    { message, ...(code ? { code } : {}), ...(rejection ? { rejection } : {}) },
    { status, headers: NO_STORE_HEADERS },
  );

async function admit(request: Request, context: Context) {
  const session = await requireSession();
  if (!session) {
    return { ok: false as const, response: jsonError("انتهت الجلسة. سجّل الدخول من جديد.", 401) };
  }
  if (session.role !== "admin") {
    return { ok: false as const, response: jsonError("اعتماد نطاق المتابعات للإدارة فقط.", 403) };
  }
  for (const key of ["canViewPlans", "canViewPatientPayments"]) {
    if (!(await hasLiveStaffRolePermission(session, key))) return {ok:false as const,response:staffRolePermissionDenied(session.role,key)};
  }
  const orthoCaseId = Number((await context.params).id);
  const patientId = Number(new URL(request.url).searchParams.get("patientId"));
  if (![orthoCaseId, patientId].every((id) => Number.isSafeInteger(id) && id > 0)) {
    return { ok: false as const, response: jsonError("معرف الحالة أو المريض غير صالح.", 400) };
  }
  return { ok: true as const, session, patientId, orthoCaseId };
}

export async function GET(request: Request, context: Context) {
  try {
    const a = await admit(request, context);
    if (!a.ok) return a.response;
    return NextResponse.json(await readFollowupCoverage(a), { headers: NO_STORE_HEADERS });
  } catch (e) {
    return e instanceof FollowupCoverageError
      ? jsonError(e.message, e.status, e.code, e.rejection)
      : jsonError("تعذّر التحقق من نطاق المتابعات؛ لم يُعتبر مشمولًا أو خارج الاتفاق.", 500, "coverage_read_failed");
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const a = await admit(request, context);
    if (!a.ok) return a.response;
    if (!(await hasLiveStaffRolePermission(a.session, "canManageOrthoCoverage"))) return staffRolePermissionDenied(a.session.role,"canManageOrthoCoverage");
    let command: unknown;
    try {
      command = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    } catch (e) {
      return bodyErrorResponse(e) ?? jsonError("طلب غير صالح.", 400);
    }
    const result = await appendFollowupCoverage({ ...a, command });
    return NextResponse.json(result, { status: result.replayed ? 200 : 201, headers: NO_STORE_HEADERS });
  } catch (e) {
    return e instanceof FollowupCoverageError
      ? jsonError(e.message, e.status, e.code, e.rejection)
      : jsonError("تعذّر تأكيد حفظ القرار؛ راجع السجل قبل إنشاء طلب جديد.", 500, "coverage_result_unknown");
  }
}

export async function PUT(request: Request, context: Context) {
  try {
    const a = await admit(request, context);
    if (!a.ok) return a.response;
    let command: unknown;
    try {
      command = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    } catch (e) {
      return bodyErrorResponse(e) ?? jsonError("طلب غير صالح.", 400);
    }
    return NextResponse.json(await readFollowupCoverageCommandStatus({ ...a, command }), {
      headers: NO_STORE_HEADERS,
    });
  } catch (e) {
    return e instanceof FollowupCoverageError
      ? jsonError(e.message, e.status, e.code, e.rejection)
      : jsonError("تعذّر التحقق من نتيجة الطلب؛ يبقى معلّقًا.", 500, "coverage_result_unknown");
  }
}
