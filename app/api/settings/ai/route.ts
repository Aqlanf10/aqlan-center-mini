import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { getAiSettings, saveAiSettings, toAiSettingsView, validateAiInput, isAiProvider } from "@/lib/ai";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

const denied = () =>
  privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

/**
 * إعدادات خدمة الذكاء الاصطناعي — مسار المدير وحده.
 *
 * المفتاح لا يخرج من هنا أبدًا: القراءة تعيد بصمة مُقنَّعة، والحفظ يشفّر قبل
 * القاعدة. حتى رسائل الخطأ لا تعيد ما أُرسل.
 */
export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إعدادات الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }
  try {
    return privateJson(toAiSettingsView(await getAiSettings()));
  } catch {
    return privateJson({ message: "تعذّر تحميل إعدادات الذكاء الاصطناعي." }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إعدادات الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }

  let body: unknown;
  try { body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES); } catch (error) { const bounded = bodyErrorResponse(error); if (bounded) {
      bounded.headers.set("Cache-Control", "no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return privateJson({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = body as Record<string, unknown>;

  // PUT replaces the complete settings. Never silently disable a provider
  // because a JSON caller omitted or misspelled the boolean value.
  if (typeof source.enabled !== "boolean") {
    return privateJson({ message: "حالة تفعيل الخدمة يجب أن تكون قيمة منطقية." }, { status: 400 });
  }
  const enabled = source.enabled;
  const provider = source.provider;
  if (!isAiProvider(provider)) {
    return privateJson({ message: "المزوّد غير معروف." }, { status: 400 });
  }
  if (typeof source.baseUrl !== "string" || typeof source.model !== "string") {
    return privateJson({ message: "قيم ناقصة أو غير صالحة." }, { status: 400 });
  }
  if (source.apiKey !== undefined && source.apiKey !== null && typeof source.apiKey !== "string") {
    return privateJson({ message: "المفتاح نصّ فقط." }, { status: 400 });
  }

  const apiKey = typeof source.apiKey === "string" ? source.apiKey : undefined;
  const input = { enabled, provider, baseUrl: source.baseUrl, model: source.model, apiKey };

  const problem = validateAiInput(input);
  if (problem) {
    return privateJson({ message: problem }, { status: 400 });
  }

  try {
    // A key saved for another provider or endpoint cannot authorize this one.
    if (enabled && !apiKey?.trim()) {
      const existing = await getAiSettings();
      if (!existing.hasKey || existing.provider !== provider ||
          existing.baseUrl !== input.baseUrl.trim()) {
        return privateJson(
          { message: "لا يمكن تمكين الخدمة قبل إدخال مفتاح للمزوّد والعنوان المحددين." },
          { status: 400 },
        );
      }
    }
    await saveAiSettings(input, session.username, session.role);
    return privateJson(toAiSettingsView(await getAiSettings()));
  } catch {
    return privateJson({ message: "تعذّر حفظ إعدادات الذكاء الاصطناعي." }, { status: 500 });
  }
}
