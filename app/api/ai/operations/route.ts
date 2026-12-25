import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { hasLiveStaffRolePermission, staffRolePermissionDenied } from "@/lib/staff-role-permissions-server";
import { canUseAiChat, isAdmin } from "@/lib/roles";
import { getAiSettings } from "@/lib/ai";
import { listAudit, listUsers, recordAudit } from "@/lib/db";
import { evaluateOwnerAuthorityForSession, resolveOwnerProofConfig } from "@/lib/owner-proof-runtime";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { probeLocalLlm } from "@/lib/local-llm/client";
import { RECOMMENDED_LOCAL_MODELS } from "@/lib/local-llm/config";
import { loadLocalNluWeights } from "@/lib/local-llm/nlu-classifier";
import { AI_TOOL_POLICIES } from "@/lib/ai-tools/policy";
import { listRegisteredAiModules } from "@/lib/ai-tools/module-registrar";
import { isContainedAssistantTool } from "@/lib/ai-tools/contained-tools";
import {
  loadOwnerLongTermProfile,
  loadPrivateAiConfig,
  saveOwnerLongTermProfile,
  savePrivateAiConfig,
} from "@/lib/ai-private-config";
import { listAllClinicalReferences } from "@/lib/local-llm/clinical-rag";
import { listAiProviders } from "@/lib/ai-providers/registry";

export const dynamic = "force-dynamic";

function privateJson(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

async function authorizeOwnerOrAdmin(session: NonNullable<Awaited<ReturnType<typeof requireSession>>>) {
  if (!isAdmin(session.role)) {
    return { ok: false as const, status: 403 as const, message: "إدارة إعدادات AQLAN PRIVATE AI محصورة بالمالك/المدير فقط." };
  }
  const proofConfigured = resolveOwnerProofConfig().kind !== "unconfigured";
  let ownerAuth: Awaited<ReturnType<typeof evaluateOwnerAuthorityForSession>> | null = null;
  try {
    ownerAuth = await evaluateOwnerAuthorityForSession(session);
  } catch {
    ownerAuth = null;
  }
  if (!ownerAuth || (proofConfigured && ownerAuth.proofState === "unreachable")) {
    return {
      ok: false as const,
      status: 503 as const,
      message: "خدمة إثبات هوية المالك غير متاحة حاليًا — تُحجب تعديلات إعدادات الذكاء الاصطناعي لحين عودة الخدمة.",
    };
  }
  // إذا كان حساب المالك مربوطًا فعليًا، تُحصر التعديلات الحساسة بالمالك الموثّق
  if (ownerAuth.boundOwnerUserId !== null && !ownerAuth.isVerifiedOwner) {
    return { ok: false as const, status: 403 as const, message: "تعديل مفاتيح AQLAN PRIVATE AI محصور بحساب المالك الموثّق فقط." };
  }
  if (!ownerAuth.isVerifiedOwner && !(await hasLiveStaffRolePermission(session, "canEditOperationalSettings"))) {
    return { ok: false as const, status: 403 as const, message: "لم تمنح الإدارة هذا الموظف صلاحية «تعديل الإعدادات التشغيلية»." };
  }
  return { ok: true as const };
}

export async function GET() {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  if (!isAdmin(session.role)) {
    return privateJson({ message: "إدارة المساعد الذكي المدمج متاحة للمدير فقط." }, 403);
  }
  if (!(await hasLiveStaffRolePermission(session, "canViewSettings"))) {
    return staffRolePermissionDenied(session.role, "canViewSettings");
  }

  const [aiSettings, privateConfig, ownerProfile, probe, auditAll, users, ragDocs, externalProviders] =
    await Promise.all([
      getAiSettings().catch(() => ({ enabled: true, model: "embedded-only", provider: "custom" as const })),
      loadPrivateAiConfig(),
      loadOwnerLongTermProfile(),
      probeLocalLlm(),
      listAudit({ limit: 40 }).catch(() => []),
      listUsers().catch(() => []),
      listAllClinicalReferences().catch(() => []),
      listAiProviders().catch(() => []),
    ]);

  const nlu = loadLocalNluWeights();
  const mem = process.memoryUsage();
  const effectiveEnabled = aiSettings.enabled && privateConfig.aiAssistantEnabled;

  const recentAiAudit = auditAll
    .filter((row) => String(row.action || "").startsWith("ai."))
    .slice(0, 15)
    .map((row) => ({
      id: row.id,
      createdAt: row.createdAt,
      actor: row.actor || "system",
      actorRole: row.actorRole || "—",
      action: row.action,
      summary: row.summary || row.entity || "—",
    }));

  const userPermissions = users.map((u) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName || u.username,
    role: u.role,
    isActive: u.isActive,
    canUseAi: canUseAiChat(u.role, u.permissions),
    canViewClinicFinance: u.role === "admin" || Boolean(u.permissions?.canViewClinicFinance),
    canViewXrays: u.role === "admin" || (u.role === "doctor" && u.permissions?.canViewXrays !== false),
    canViewAllPatients: u.role === "admin" || u.role === "reception" || Boolean(u.permissions?.canViewAllPatients),
  }));

  const activeEngineMode = !effectiveEnabled
    ? "disabled"
    : privateConfig.privateAiEnabled && probe.available
      ? "generative_plus_embedded"
      : "embedded_autonomous";

  return privateJson({
    ok: true,
    enabled: effectiveEnabled,
    modelProfile: privateConfig.activeLocalModel,
    privateMode: !privateConfig.externalAiEnabled,
    privateConfig: {
      ...privateConfig,
      aiAssistantEnabled: effectiveEnabled,
    },
    ownerProfile,
    activeEngineMode,
    runtimeMode: process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_ENVIRONMENT ? "railway_cloud" : "local_server",
    localLlm: probe,
    embeddedNlu: nlu
      ? {
          modelName: nlu.modelName,
          version: nlu.version,
          trainedAt: nlu.trainedAt,
          trainSamples: nlu.trainSamples,
          numClasses: nlu.labels.length,
          valAccuracy: nlu.valAccuracy,
          testAccuracy: nlu.testAccuracy,
        }
      : null,
    resources: {
      processRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      uptimeSeconds: Math.round(process.uptime()),
      registeredToolsCount: Object.keys(AI_TOOL_POLICIES).length,
      ragDocumentsCount: ragDocs.length,
      paymentToolContained: isContainedAssistantTool("record_patient_payment"),
    },
    externalProviders: externalProviders.map((p) => ({
      id: p.id,
      name: p.name,
      model: p.model,
      models: p.models,
      enabled: p.enabled,
      hasKey: Boolean(p.apiKeyEnc),
    })),
    modules: listRegisteredAiModules(),
    recommendedModels: RECOMMENDED_LOCAL_MODELS,
    recentAudit: recentAiAudit,
    userPermissions,
  });
}

export async function PUT(request: Request) {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  const authz = await authorizeOwnerOrAdmin(session);
  if (!authz.ok) return privateJson({ message: authz.message }, authz.status);

  let body: unknown;
  try {
    body = await readJsonBody(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "private, no-store");
      return bounded;
    }
    return privateJson({ message: "طلب غير صالح." }, 400);
  }

  const src = (body ?? {}) as Record<string, unknown>;

  // 1) تحديث أسلوب وتفضيلات المالك طويلة المدى إن وُجدت
  if (src.ownerProfile && typeof src.ownerProfile === "object" && !Array.isArray(src.ownerProfile)) {
    const p = src.ownerProfile as Record<string, unknown>;
    const savedProfile = await saveOwnerLongTermProfile(
      {
        communicationStyle: typeof p.communicationStyle === "string" ? p.communicationStyle : "",
        managementPreferences: Array.isArray(p.managementPreferences) ? p.managementPreferences.map(String) : [],
        standingInstructions: Array.isArray(p.standingInstructions) ? p.standingInstructions.map(String) : [],
      },
      session.username,
    );
    await recordAudit({
      action: "ai.owner_profile.update",
      entity: "ai_settings",
      entityId: "owner_profile",
      entityLabel: "تحديث أسلوب وتفضيلات المالك لـ AQLAN PRIVATE AI",
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});
    return privateJson({ ok: true, ownerProfile: savedProfile });
  }

  // 2) تحديث مفاتيح التحكم الخادمية لـ AQLAN PRIVATE AI
  const patch: Parameters<typeof savePrivateAiConfig>[0] = {};
  if (typeof src.enabled === "boolean") patch.aiAssistantEnabled = src.enabled;
  if (typeof src.aiAssistantEnabled === "boolean") patch.aiAssistantEnabled = src.aiAssistantEnabled;
  if (typeof src.privateAiEnabled === "boolean") patch.privateAiEnabled = src.privateAiEnabled;
  if (typeof src.externalAiEnabled === "boolean") patch.externalAiEnabled = src.externalAiEnabled;
  if (typeof src.externalAiFallback === "boolean") patch.externalAiFallback = src.externalAiFallback;
  if (typeof src.localMemoryEnabled === "boolean") patch.localMemoryEnabled = src.localMemoryEnabled;
  if (typeof src.supervisedLearningEnabled === "boolean") patch.supervisedLearningEnabled = src.supervisedLearningEnabled;
  if (typeof src.aiActionsEnabled === "boolean") patch.aiActionsEnabled = src.aiActionsEnabled;
  if (typeof src.voiceAssistantEnabled === "boolean") patch.voiceAssistantEnabled = src.voiceAssistantEnabled;
  if (typeof src.modelProfile === "string" && src.modelProfile.trim()) patch.activeLocalModel = src.modelProfile.trim();
  if (typeof src.activeLocalModel === "string" && src.activeLocalModel.trim()) {
    patch.activeLocalModel = src.activeLocalModel.trim();
  }
  if (src.activeExternalProviderId === null || typeof src.activeExternalProviderId === "string") {
    patch.activeExternalProviderId = src.activeExternalProviderId;
  }
  if (src.activeExternalModel === null || typeof src.activeExternalModel === "string") {
    patch.activeExternalModel = src.activeExternalModel;
  }

  if (Object.keys(patch).length === 0) {
    return privateJson({ message: "يرجى تحديد إعداد واحد على الأقل للتحديث." }, 400);
  }

  try {
    const saved = await savePrivateAiConfig(patch, session.username);
    await recordAudit({
      action: "ai.server_agent.settings_update",
      entity: "ai_settings",
      entityId: "1",
      entityLabel: "تحديث مفاتيح التحكم الخادمية لـ AQLAN PRIVATE AI",
      details: patch as Record<string, unknown>,
      actor: session.username,
      actorRole: session.role,
    }).catch(() => {});

    return privateJson({
      ok: true,
      enabled: saved.aiAssistantEnabled,
      modelProfile: saved.activeLocalModel,
      privateConfig: saved,
    });
  } catch (err) {
    return privateJson(
      { message: err instanceof Error ? err.message : "تعذّر حفظ إعدادات المساعد." },
      400,
    );
  }
}

/** اختبار الاتصال المباشر بخادم النموذج التوليدي الخاص (Private Local AI) وقياس زمن الاستجابة. */
export async function POST() {
  const session = await requireSession();
  if (!session) return privateJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  const authz = await authorizeOwnerOrAdmin(session);
  if (!authz.ok) return privateJson({ message: authz.message }, authz.status);

  const [privateConfig, probe] = await Promise.all([loadPrivateAiConfig(), probeLocalLlm()]);
  await recordAudit({
    action: "ai.test",
    entity: "ai_settings",
    entityId: "private_local_llm",
    entityLabel: `اختبار اتصال النموذج المحلي (${probe.available ? "متصل" : "غير متصل"})`,
    details: { available: probe.available, latencyMs: probe.latencyMs, model: probe.model || privateConfig.activeLocalModel },
    actor: session.username,
    actorRole: session.role,
  }).catch(() => {});

  return privateJson({
    ok: true,
    privateAiEnabled: privateConfig.privateAiEnabled,
    privateMode: !privateConfig.externalAiEnabled,
    probe,
  });
}
