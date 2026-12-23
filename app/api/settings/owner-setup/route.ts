import { NextResponse } from "next/server";
import { ensureSchema, getPool } from "@/lib/db";
import { bodyErrorResponse, hasJsonContentType, readJsonBody } from "@/lib/http-body";
import {
  buildOwnerIdentityStatusPayload,
  evaluateOwnerAuthorityForSession,
  redeemOwnerIdentityCode,
} from "@/lib/owner-proof-runtime";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";
import { requireSession } from "@/lib/session";
import { SESSION_COOKIE, staffSessionCookieSecure } from "@/lib/sessionCookie";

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
    {
      code: "forbidden",
      message: "إعداد حساب المالك متاح لحساب الإدارة أو الطبيب المصرّح له فقط.",
    },
    { status: 403, headers: NO_STORE_HEADERS },
  );
}

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  await ensureSchema();

  const [ownerIdentity, evaluated] = await Promise.all([
    buildOwnerIdentityStatusPayload(session),
    evaluateOwnerAuthorityForSession(session),
  ]);
  if (!ownerIdentity) return unauthorized();

  const ownerBound =
    ownerIdentity.state === "bound_self" ||
    ownerIdentity.state === "bound_other" ||
    ownerIdentity.state === "credential_rotated_self";

  let boundUsername: string | null = null;
  if (ownerIdentity.state === "bound_self") {
    boundUsername = ownerIdentity.account.username;
  } else if (
    (ownerIdentity.state === "bound_other" ||
      ownerIdentity.state === "credential_rotated_self") &&
    evaluated.boundOwnerUserId !== null
  ) {
    try {
      const { rows } = await getPool().query<{ username: string }>(
        "SELECT username FROM users WHERE id = $1 LIMIT 1",
        [evaluated.boundOwnerUserId],
      );
      boundUsername = rows[0]?.username ?? null;
    } catch {
      boundUsername = null;
    }
  }

  const environmentLabel = ownerIdentity.scope
    ? `${ownerIdentity.scope.clinic} / ${ownerIdentity.scope.environment}`
    : "غير مهيأ";

  const ownerSummary = ownerBound
    ? {
        username: boundUsername,
        bindingVersion:
          ownerIdentity.binding?.bindingGeneration ??
          evaluated.bindingGeneration ??
          "",
        verifiedBy: "owner_proof",
      }
    : null;

  return NextResponse.json(
    {
      ownerBound,
      currentUserIsOwner: ownerIdentity.isOwner,
      currentUserEligible:
        ownerIdentity.state === "unbound" &&
        ownerIdentity.proofServiceConfigured &&
        ownerIdentity.proofServiceReachable &&
        (session.role === "admin" || session.role === "doctor"),
      environmentLabel,
      ownerSummary,
      ownerIdentity,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  if (session.role !== "admin" && session.role !== "doctor") {
    return forbiddenRole();
  }

  let limit: Awaited<ReturnType<typeof consumeSecurityLimit>>;
  try {
    limit = await consumeSecurityLimit({
      scope: "owner-setup",
      identifier: String(session.userId),
      maximum: 10,
      windowMinutes: 15,
      headers: request.headers,
      failClosed: true,
    });
  } catch {
    return NextResponse.json(
      {
        code: "rate_limit_unavailable",
        message: "تعذّر التحقق من حدّ المحاولات مؤقتًا. أعد المحاولة لاحقًا.",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (!limit.allowed) {
    return NextResponse.json(
      {
        code: "rate_limited",
        message: "محاولات كثيرة على إعداد حساب المالك. أعد المحاولة لاحقًا.",
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(Math.max(1, limit.retryAfterSeconds)),
        },
      },
    );
  }

  const contentType = request.headers.get("content-type");
  if (contentType && !hasJsonContentType(request)) {
    return NextResponse.json(
      { message: "الطلب يجب أن يكون JSON." },
      { status: 415, headers: NO_STORE_HEADERS },
    );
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
  const rawCode =
    typeof source.code === "string"
      ? source.code
      : typeof source.token === "string"
        ? source.token
        : "";

  await ensureSchema();
  const result = await redeemOwnerIdentityCode(session, rawCode);
  if (!result.ok) {
    return NextResponse.json(
      {
        code:
          result.status === 400
            ? "invalid_owner_code"
            : result.status === 503
              ? "owner_proof_unavailable"
              : "owner_code_rejected",
        message: result.message,
      },
      { status: result.status, headers: NO_STORE_HEADERS },
    );
  }

  const environmentLabel = result.payload.scope
    ? `${result.payload.scope.clinic} / ${result.payload.scope.environment}`
    : "غير مهيأ";

  const response = NextResponse.json(
    {
      ok: true,
      requiresFreshLogin: true,
      ownerUserId: result.payload.account.id,
      ownerUsername: result.payload.account.username,
      bindingVersion: result.payload.binding?.bindingGeneration ?? null,
      environmentLabel,
      ownerIdentity: result.payload,
      message:
        "تم ربط حسابك الحالي بصفته «المالك» بنجاح دون إنشاء حساب مكرر أو تغيير كلمة المرور. سجّل الدخول من جديد لتفعيل صفة «المالك».",
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );

  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    secure: staffSessionCookieSecure(request.headers.get("host")),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
