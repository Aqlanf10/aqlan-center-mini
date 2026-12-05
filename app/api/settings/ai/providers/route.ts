import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  listAiProviders,
  saveAiProvider,
  AiProviderCredentialConflictError,
  toAiProviderView,
  validateProviderInput,
} from "@/lib/ai-providers/registry";
import { AI_PROVIDER_PRESETS } from "@/lib/ai-providers/presets";
import type { AiProviderInput } from "@/lib/ai-providers/types";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

const denied = () =>
  privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إعدادات مزودي الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }

  try {
    const configs = await listAiProviders();
    const providers = configs.map(toAiProviderView);

    return privateJson({
      providers,
      presets: AI_PROVIDER_PRESETS,
    });
  } catch {
    // Database and driver errors may contain provider configuration or credentials.
    return privateJson(
      { message: "تعذّر تحميل مزودي الذكاء الاصطناعي." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إضافة مزود ذكاء اصطناعي للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try {
    /* (P2/S8) إعدادات المزود جسم صغير — الحد الأضيق للإعدادات. */
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح (JSON غير صحيح)." }, { status: 400 });
  }

  const input = (body ?? {}) as AiProviderInput;
  const validationProblem = validateProviderInput(input);
  if (validationProblem) {
    return privateJson({ message: validationProblem }, { status: 400 });
  }

  try {
    const saved = await saveAiProvider(input, session.username, session.role);
    return privateJson({
      ok: true,
      provider: toAiProviderView(saved),
    });
  } catch (err) {
    if (err instanceof AiProviderCredentialConflictError) {
      return privateJson({ message: err.message }, { status: 409 });
    }
    // Never expose raw driver, encryption or audit errors to the client.
    return privateJson(
      { message: "تعذّر حفظ المزود." },
      { status: 500 },
    );
  }
}
