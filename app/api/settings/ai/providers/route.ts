import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import {
  listAiProviders,
  saveAiProvider,
  toAiProviderView,
  validateProviderInput,
} from "@/lib/ai-providers/registry";
import { AI_PROVIDER_PRESETS } from "@/lib/ai-providers/presets";
import type { AiProviderInput } from "@/lib/ai-providers/types";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";

export const dynamic = "force-dynamic";

const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function GET() {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إعدادات مزودي الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewSettings"))) {
    return staffRolePermissionDenied(session.role, "canViewSettings");
  }

  try {
    const configs = await listAiProviders();
    const providers = configs.map(toAiProviderView);

    return NextResponse.json(
      {
        providers,
        presets: AI_PROVIDER_PRESETS,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { message: "تعذّر تحميل مزودي الذكاء الاصطناعي. أعد المحاولة لاحقًا." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return NextResponse.json({ message: "إضافة مزود ذكاء اصطناعي للمدير وحده." }, { status: 403 });
  }
  if (!(await hasLiveStaffRolePermission(session, "canEditOperationalSettings"))) {
    return staffRolePermissionDenied(session.role, "canEditOperationalSettings");
  }

  let body: unknown;
  try {
    /* (P2/S8) إعدادات المزود جسم صغير — الحد الأضيق للإعدادات. */
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح (JSON غير صحيح)." }, { status: 400 });
  }

  const input = (body ?? {}) as AiProviderInput;
  const validationProblem = validateProviderInput(input);
  if (validationProblem) {
    return NextResponse.json({ message: validationProblem }, { status: 400 });
  }

  try {
    const saved = await saveAiProvider(input, session.username, session.role);
    return NextResponse.json(
      {
        ok: true,
        provider: toAiProviderView(saved),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { message: "تعذّر حفظ مزود الذكاء الاصطناعي. أعد المحاولة لاحقًا." },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
