import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername, recordAudit } from "@/lib/db";
import { canUseAiChat } from "@/lib/roles";
import { hasLiveStaffRolePermission } from "@/lib/staff-role-permissions-server";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { AI_CHAT_BODY_LIMIT_BYTES, AI_CHAT_RATE_LIMIT } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";
import {
  approveAndExportLearningForTraining,
  clearUserMemory,
  deleteLearnedPreference,
  listLearnedPreferences,
  loadUserMemory,
  saveLearnedPreference,
} from "@/lib/agent/memory-store";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function isDbOnline(): boolean {
  if (process.env.CI === "true") return false;
  const url = (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    ""
  ).toLowerCase();
  if (
    url.includes("127.0.0.1:5432/aqlan_center_ci") ||
    url.includes("ci:ci@") ||
    url.includes("ci-placeholder") ||
    url.includes("ep-ci-placeholder")
  ) {
    return false;
  }
  return Boolean(url || process.env.USE_LOCAL_DB === "true");
}

async function authorizeStaffChat() {
  const session = await requireSession();
  if (!session) return { error: privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401) };
  const user = await findUserByUsername(session.username);
  if (!user || !user.isActive) {
    return { error: privateJson({ message: "حساب المستخدم غير نشط أو غير موجود." }, 403) };
  }
  const hasPermission =
    canUseAiChat(session.role, user.permissions) &&
    (await hasLiveStaffRolePermission(session, "canUseAiChat"));
  if (!hasPermission) {
    return { error: privateJson({ message: "ليس لديك صلاحية استخدام المساعد الذكي." }, 403) };
  }
  return { error: null, session, user } as const;
}

export async function GET(request: Request) {
  const auth = await authorizeStaffChat();
  if (auth.error) return auth.error;
  const isDbConnected = isDbOnline();
  const sessionId =
    new URL(request.url).searchParams.get("sessionId")?.trim() || `s_${auth.session.expiresAt}`;
  const [memory, preferences] = await Promise.all([
    loadUserMemory({ userId: auth.user.id, sessionId, session: auth.session, isDbConnected }),
    listLearnedPreferences(auth.user.id, isDbConnected),
  ]);
  return privateJson({ ok: true, memory, preferences });
}

export async function POST(request: Request) {
  const auth = await authorizeStaffChat();
  if (auth.error) return auth.error;

  const limit = await consumeSecurityLimit({
    scope: "ai-memory",
    identifier: String(auth.user.id),
    maximum: AI_CHAT_RATE_LIMIT.maximum,
    windowMinutes: AI_CHAT_RATE_LIMIT.windowMinutes,
    headers: request.headers,
    failClosed: true,
  }).catch(() => null);
  if (!limit) return privateJson({ message: "الخدمة غير متاحة مؤقتًا." }, 503);
  if (!limit.allowed) return privateJson({ message: "طلبات كثيرة. أعد المحاولة بعد قليل." }, 429);

  let body: unknown;
  try {
    body = await readJsonBody(request, AI_CHAT_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "private, no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح." }, 400);
  }

  const src = (body ?? {}) as Record<string, unknown>;
  const action = typeof src.action === "string" ? src.action : "save_preference";
  const isDbConnected = isDbOnline();

  if (action === "clear_memory") {
    const sessionId =
      typeof src.sessionId === "string" && src.sessionId.trim()
        ? src.sessionId.trim()
        : `s_${auth.session.expiresAt}`;
    await clearUserMemory(auth.user.id, isDbConnected, sessionId);
    await recordAudit({
      action: "ai.memory.clear",
      entity: "ai_memory",
      entityId: String(auth.user.id),
      entityLabel: `مسح ذاكرة المساعد للمستخدم ${auth.session.username}`,
      details: { sessionId },
      actor: auth.session.username,
      actorRole: auth.session.role,
    }).catch(() => {});
    return privateJson({ ok: true, cleared: true, sessionId });
  }

  if (action === "export_training") {
    if (auth.session.role !== "admin") {
      return privateJson({ message: "اعتماد وتصدير التصحيحات للتدريب متاح للمدير فقط." }, 403);
    }
    const entryId = typeof src.entryId === "string" ? src.entryId.trim() : undefined;
    const exported = await approveAndExportLearningForTraining({
      userId: auth.user.id,
      username: auth.session.username,
      role: auth.session.role,
      entryId,
      isDbConnected,
    });
    if (!exported.ok) return privateJson({ message: exported.message }, 403);
    return privateJson({ ok: true, count: exported.count, jsonl: exported.jsonlLines.join("\n") });
  }

  const phrase = typeof src.phrase === "string" ? src.phrase.trim() : "";
  const meaning = typeof src.meaning === "string" ? src.meaning.trim() : "";
  const scope = src.scope === "clinic" && auth.session.role === "admin" ? "clinic" : "personal";
  const saved = await saveLearnedPreference({
    userId: auth.user.id,
    username: auth.session.username,
    role: auth.session.role,
    phrase,
    meaning,
    scope,
    isDbConnected,
  });
  if (!saved.ok) return privateJson({ message: saved.message }, 400);
  return privateJson({ ok: true, entry: saved.entry }, 201);
}

export async function DELETE(request: Request) {
  const auth = await authorizeStaffChat();
  if (auth.error) return auth.error;

  const id = new URL(request.url).searchParams.get("id")?.trim() || "";
  if (!id || id.length > 80) {
    return privateJson({ message: "معرّف التفضيل غير صالح." }, 400);
  }
  const removed = await deleteLearnedPreference({
    userId: auth.user.id,
    username: auth.session.username,
    role: auth.session.role,
    entryId: id,
    isDbConnected: isDbOnline(),
  });
  if (!removed) {
    return privateJson({ message: "التفضيل غير موجود أو ليس ضمن صلاحيتك." }, 404);
  }
  return privateJson({ ok: true, deletedId: id });
}
