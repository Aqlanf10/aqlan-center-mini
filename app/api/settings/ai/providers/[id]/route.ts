import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";
import {
  getAiProvider,
  saveAiProvider,
  deleteAiProvider,
  toAiProviderView,
  validateProviderInput,
} from "@/lib/ai-providers/registry";
import type { AiProviderInput } from "@/lib/ai-providers/types";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return NextResponse.json(body, { ...init, headers });
}

const denied = () =>
  privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "تعديل مزود الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }

  const { id } = await params;
  let existing: Awaited<ReturnType<typeof getAiProvider>>;
  try {
    existing = await getAiProvider(id);
  } catch {
    return privateJson({ message: "تعذّر تحديث المزود." }, { status: 500 });
  }
  if (!existing) {
    return privateJson({ message: "المزود غير موجود." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح (JSON غير صحيح)." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return privateJson({ message: "بيانات المزود غير صالحة." }, { status: 400 });
  }
  const input = { ...body, id } as AiProviderInput; // تثبيت الـ id الأصلي
  const validationProblem = validateProviderInput(input);
  if (validationProblem) {
    return privateJson({ message: validationProblem }, { status: 400 });
  }

  try {
    const updated = await saveAiProvider(input, session.username, session.role);
    return privateJson({
      ok: true,
      provider: toAiProviderView(updated),
    });
  } catch {
    return privateJson(
      { message: "تعذّر تحديث المزود." },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return denied();
  if (!isAdmin(session.role)) {
    return privateJson({ message: "حذف مزود الذكاء الاصطناعي للمدير وحده." }, { status: 403 });
  }

  const { id } = await params;
  try {
    const result = await deleteAiProvider(id, session.username, session.role);
    if (!result.ok) {
      return privateJson({ message: result.message || "تعذر الحذف." }, { status: 400 });
    }
    return privateJson({ ok: true });
  } catch {
    return privateJson({ message: "تعذّر حذف المزود." }, { status: 500 });
  }
}
