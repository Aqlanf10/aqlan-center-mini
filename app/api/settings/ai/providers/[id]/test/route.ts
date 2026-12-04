import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { testAiProviderConnection } from "@/lib/ai-providers/registry";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { AI_PROVIDER_TEST_RATE_LIMIT, SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

const denied = () =>
  privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "اختبار الاتصال للمدير وحده." }, { status: 403 });
  }

  const { id } = await params;

  /* (P2/S10) اختبار الاتصال نداء صادر فعلي إلى مزود — حدّ موزّع لكل مدير
     يمنع الاستنزاف والتكلفة، وبصمة HMAC لا تخزّن مفتاحًا خامًا. */
  let limit: Awaited<ReturnType<typeof consumeSecurityLimit>>;
  try {
    limit = await consumeSecurityLimit({
      scope: "ai-provider-test",
      identifier: session.username,
      maximum: AI_PROVIDER_TEST_RATE_LIMIT.maximum,
      windowMinutes: AI_PROVIDER_TEST_RATE_LIMIT.windowMinutes,
      headers: request.headers,
      failClosed: true,
    });
  } catch {
    // This endpoint can incur external provider costs. Never continue when
    // distributed rate-limit accounting cannot be established.
    return privateJson(
      { message: "اختبار الاتصال غير متاح مؤقتًا. أعد المحاولة لاحقًا." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!limit.allowed) {
    return privateJson(
      { message: "اختبارات اتصال كثيرة. أعد المحاولة بعد قليل." },
      { status: 429, headers: { "Retry-After": String(Math.max(1, limit.retryAfterSeconds)) } },
    );
  }

  let body: unknown = null;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "no-store");
      return bounded;
    }
    // A broken or already-consumed request stream must not become a paid
    // connection test against the stored credential.
    return privateJson({ message: "طلب غير صالح." }, { status: 400 });
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return privateJson({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = body as Record<string, unknown>;
  // Only an explicit empty object tests the saved key. A typo or a blank
  // temporary override must not silently fall back to a paid saved-key test.
  if (Object.keys(source).some(key => key !== "apiKey") ||
      ("apiKey" in source && (typeof source.apiKey !== "string" || !source.apiKey.trim()))) {
    return privateJson({ message: "طلب غير صالح." }, { status: 400 });
  }
  const apiKey = typeof source.apiKey === "string" ? source.apiKey : undefined;

  try {
    const outcome = await testAiProviderConnection(
      id,
      apiKey,
      session.username,
      session.role,
    );
    // A successful temporary-key probe is not evidence that the saved key works.
    // Keep the distinction visible even in clients that only display message.
    return privateJson(apiKey !== undefined && outcome.ok
      ? { ...outcome, message: outcome.message + " — اختبار مفتاح مؤقت فقط؛ لم يُعتمد المفتاح المحفوظ." }
      : outcome);
  } catch {
    // Unexpected registry, database or encryption exceptions may contain
    // arbitrary credentials; never echo them, even after pattern redaction.
    // Expected provider failures are returned as classified outcomes above.
    return privateJson(
      { ok: false, message: "تعذّر فحص الاتصال بالمزوّد.", latencyMs: 0 },
      { status: 500 },
    );
  }
}
