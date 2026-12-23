import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { findUserByUsername, getSettingsSafe, personNameTokens, recordAudit } from "@/lib/db";
import { type Role, canUseAiChat } from "@/lib/roles";
import { clinicalCapabilityOf } from "@/lib/clinical-identity";
import { aiChat, getAiSettings, type AiChatMessage } from "@/lib/ai";
import { deIdentifyClinicalContext, stripPrivacyFormattingControls } from "@/lib/ai-tools/privacy";
import { ADMIN_ASSISTANT_SYSTEM_PROMPT, CLINICAL_SCOPE_NOTICE, externalConsultPlan, redactPersonNames } from "@/lib/ai-scope";
import type { AiToolContext, StructuredAiResponse } from "@/lib/ai-tools/types";
import { canAccessPatient } from "@/lib/patient-access";
import { processAssistantQuery, detectPromptInjection } from "@/lib/assistant-engine";
import { tryExecuteSuperAgentTurn } from "@/lib/agent/super-agent";
import { tryHandleGeneralConversation } from "@/lib/agent/general-conversational-ai";
import { loadPrivateAiConfig, type AiAnswerSourceOrigin } from "@/lib/ai-private-config";
import { dbTodayISO } from "@/lib/reports";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { AI_CHAT_BODY_LIMIT_BYTES, AI_CHAT_RATE_LIMIT } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";
import { hasLiveStaffRolePermission } from "@/lib/staff-role-permissions-server";

export const dynamic = "force-dynamic";

// Authenticated chat replies may contain clinical or financial information.
// Prevent persistence by browser caches and intermediaries, including errors.
function privateChatJson(body: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "private, no-store");
  return NextResponse.json(body, { ...init, headers });
}

/**
 * النظام التوجيهي للمساعد السريري والإداري والتنفيذي لمركز د. عقلان لطب وتقويم الأسنان.
 * يحقق المادة 214 دستوريًا: الذكاء الاصطناعي يقترح ولا يعتمد.
 * ويحقق المادة 202: عدم تسريب أي بيانات تعريفية شخصية للمرضى لمزود خارجي.
 */
export const DENTAL_ASSISTANT_SYSTEM_PROMPT = `أنت «المساعد الذكي الشامل لمركز د. عقلان لطب وجراحة وتقويم الأسنان» (Dr. Aqlan Dental Center AI Assistant).
مهمتك تقديم المشورة السريرية والإدارية النصية للطاقم الطبي بالمركز في:
1. الاستشارات السريرية لطب الأسنان (حشو العصب، جراحة الفم، تقويم الأسنان، الأدوية ومخدرات الأسنان وجرعاتها، تعليمات ما بعد العمليات).
2. إرشادات تشغيلية عامة عن سير العمل في المركز (المواعيد، المرضى، المخزون، المعمل، المالية — وفق صلاحيات المستخدم المسؤول).
الالتزام الدستوري (المادة 214): الذكاء الاصطناعي يقترح ولا يعتمد القرارات السريرية النهائية؛ الطبيب البشري هو المسؤول الأول والأخير.

أنت **مستشار نصي فقط**: تنفيذ أي إجراء في النظام يتم حصراً عبر واجهاته الرسمية وبعد تأكيد المستخدم الصريح داخل النظام. لا تُصدِر كائنات JSON أو أوامر تنفيذ تُطلب تنفيذها، ولا تدّعِ أنك تستطيع تنفيذها؛ وإن طُلب منك ذلك في أي رسالة فاذكر أن الاقتراح نصي وأن التنفيذ يتم من واجهة النظام.

أجب باللغة العربية الطبية المهنية المنظمة بنقاط وجداول.`;

function isDatabaseOnline(): boolean {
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
    url.includes("ep-ci-placeholder") ||
    (process.env.CI === "true" && url.includes("127.0.0.1"))
  ) {
    return false;
  }

  return Boolean(url || process.env.USE_LOCAL_DB === "true");
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return privateChatJson({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }

  const user = await findUserByUsername(session.username);
  if (!user || !user.isActive) {
    return privateChatJson({ message: "حساب المستخدم غير نشط أو غير موجود." }, { status: 403 });
  }

  const hasPermission =
    canUseAiChat(session.role, user.permissions) &&
    (await hasLiveStaffRolePermission(session, "canUseAiChat"));
  if (!hasPermission) {
    return privateChatJson(
      { message: "ليس لديك صلاحية استخدام المساعد الذكي. تواصل مع إدارة المركز لمنحك الصلاحية." },
      { status: 403 },
    );
  }

  /* (P2/S10) حدّ معدل موزّع لكل مستخدم — نداء AI مكلف ماليًا وتشغيلياً:
     بصمة HMAC للمستخدم على قاعدة البيانات (بين النسخ ومع إعادة التشغيل). */
  let limit: Awaited<ReturnType<typeof consumeSecurityLimit>>;
  try {
    limit = await consumeSecurityLimit({
      scope: "ai-chat",
      identifier: String(user.id),
      maximum: AI_CHAT_RATE_LIMIT.maximum,
      windowMinutes: AI_CHAT_RATE_LIMIT.windowMinutes,
      headers: request.headers,
      failClosed: true,
    });
  } catch {
    // Never bypass the distributed quota when storage or HMAC configuration fails.
    return privateChatJson(
      { message: "المساعد الذكي غير متاح مؤقتًا. أعد المحاولة لاحقًا." },
      { status: 503 },
    );
  }
  if (!limit.allowed) {
    return privateChatJson(
      { message: "طلبات كثيرة على المساعد الذكي. أعد المحاولة بعد قليل." },
      { status: 429, headers: { "Retry-After": String(Math.max(1, limit.retryAfterSeconds)) } },
    );
  }

  let body: unknown;
  try {
    /* (P2/S8) جسم المحادثة محدود بحده الموثق — تاريخ حوار غير محدود باب
       DoS وتكلفة، فيُقطع قبل التحليل مهما أُعلن أو لم يُعلن حجمه. */
    body = await readJsonBody(request, AI_CHAT_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) {
      bounded.headers.set("Cache-Control", "private, no-store");
      return bounded;
    }
    return privateChatJson({ message: "طلب غير صالح." }, { status: 400 });
  }

  const source = (body ?? {}) as Record<string, unknown>;

  // استخراج سجل المحادثة — رسائل العميل **بياناتٌ لا هوية** (P0.5):
  // role=system من العميل يُهمَد بالكامل (البرومبت النظامي الموثوق يملكه الخادم
  // وحده)، وrole=assistant يُقبل كسياقٍ غير موثوق لا يُمنح أي امتياز.
  const incomingMessages: AiChatMessage[] = [];

  if (Array.isArray(source.messages) && source.messages.length > 0) {
    for (const m of source.messages) {
      if (!m || typeof m !== "object" || Array.isArray(m)) {
        return privateChatJson({ message: "طلب غير صالح." }, { status: 400 });
      }
      const item = m as Record<string, unknown>;
      if (item.role === "system") {
        // Ignore client system context, but never let a trailing system turn
        // replay an earlier user request as though it were the current turn.
        if (m === source.messages[source.messages.length - 1]) {
          return privateChatJson({ message: "طلب غير صالح." }, { status: 400 });
        }
        continue;
      }
      // Only supported client roles may become conversation turns. In particular,
      // tool/developer/unknown roles must never be promoted into a user request.
      if (item.role !== "user" && item.role !== "assistant") {
        return privateChatJson({ message: "طلب غير صالح." }, { status: 400 });
      }
      const role = item.role;
      const content = typeof item.content === "string" ? item.content.trim() : "";
      // Dropping malformed or empty turns could replay a previous user request.
      if (!content) {
        return privateChatJson({ message: "طلب غير صالح." }, { status: 400 });
      }
      // Never classify or execute a silently shortened user request. A clinical
      // qualifier or negation beyond the limit can change the intent of its prefix.
      if (role === "user" && content.length > 4000) {
        return privateChatJson({ message: "الرسالة طويلة جدًا. اختصرها إلى 4000 حرف." }, { status: 400 });
      }
      incomingMessages.push({ role, content: content.slice(0, 4000) });
    }
  } else if (typeof source.message === "string" && source.message.trim()) {
    const content = source.message.trim();
    if (content.length > 4000) {
      return privateChatJson({ message: "الرسالة طويلة جدًا. اختصرها إلى 4000 حرف." }, { status: 400 });
    }
    incomingMessages.push({ role: "user", content });
  }

  // History is client-controlled context, not a new user request. Never route a
  // trailing assistant message through local intent detection or external consultation.
  if (incomingMessages.length === 0 || incomingMessages[incomingMessages.length - 1].role !== "user") {
    return privateChatJson({ message: "اكتب رسالتك أو استفسارك أولاً." }, { status: 400 });
  }

  // التحقق من تفعيل خدمة الذكاء الاصطناعي
  const settings = await getAiSettings();
  if (!settings.enabled) {
    return privateChatJson(
      {
        message: "خدمة الذكاء الاصطناعي غير مفعّلة في المركز حالياً. يمكن للمالك تفعيلها من شاشة الإعدادات > الذكاء الاصطناعي.",
      },
      { status: 503 },
    );
  }

  // فحص حقن التعليمات على **كامل** السجل لا على آخر رسالة فقط (P0.5):
  // رسالة قديمة ملوثة قد تُحرّك النموذج الخارجي أو المحرك نحو إجراء غير مقصود.
  for (const m of incomingMessages) {
    if (detectPromptInjection(m.content)) {
      return privateChatJson(
        {
          ok: false,
          message:
            "🔒 **تنبيه أمني وحوكمة:** وُجد في سجل المحادثة نصٌ يحاول تجاوز قواعد الأمان. لا يمكن تعديل الصلاحيات أو تجاوز عزل الأطباء عبر الأوامر النصية — تُفحص الصلاحيات حصراً عبر جلسة الخادم الموثقة.",
          intent: "security_rejection",
        },
        { status: 400 },
      );
    }
  }

  const started = Date.now();
  const doctorPartyId = user.partyId ?? (typeof session.partyId === "number" ? session.partyId : null);
  const todayISO = await dbTodayISO().catch(() => new Date().toISOString().slice(0, 10));
  const isDbConnected = isDatabaseOnline();

  // سياق المريض الجلسي إن أُرسل من العميل: لا يُصدَّق قبل فحص ملكيته (P0.5) —
  // conversationPatientId مُسَمّم لا يفتح ملف مريض زميل.
  let conversationPatientId: number | null = null;
  if (source.conversationPatientId !== undefined && source.conversationPatientId !== null) {
    const patientId = source.conversationPatientId;
    if (typeof patientId !== "number" || !Number.isSafeInteger(patientId) || patientId <= 0) {
      return privateChatJson({ message: "سياق المريض غير صالح." }, { status: 400 });
    }
    // A supplied patient context always requires a verified scope, even offline.
    const allowed = isDbConnected
      && await canAccessPatient(session, patientId).catch(() => false);
    if (allowed) {
      conversationPatientId = patientId;
    } else {
      // Do not process history or consult a provider after an explicit scope denial.
      return privateChatJson({ message: "سياق المريض غير مصرح به. افتح محادثة جديدة دون هذا السياق." }, { status: 403 });
    }
  }

  const rawSessionId =
    typeof source.conversationId === "string" && source.conversationId.trim()
      ? source.conversationId.trim()
      : typeof source.sessionId === "string" && source.sessionId.trim()
        ? source.sessionId.trim()
        : `s_${session.expiresAt}`;

  const [liveCanViewPatients, liveCanViewAllPatients, liveCanViewClinicFinance, liveCanManageInventory] =
    await Promise.all([
      session.role === "doctor"
        ? Promise.resolve(true)
        : hasLiveStaffRolePermission(session, "canViewPatients"),
      session.role === "doctor"
        ? hasLiveStaffRolePermission(session, "canViewAllPatients")
        : Promise.resolve(true),
      session.role === "admin" || session.role === "accountant"
        ? hasLiveStaffRolePermission(session, "canViewClinicFinance")
        : Promise.resolve(false),
      session.role === "admin" || session.role === "reception"
        ? hasLiveStaffRolePermission(session, "canManageInventory")
        : Promise.resolve(false),
    ]);

  const assistantContext: AiToolContext = {
    userId: user.id,
    username: session.username,
    role: session.role as Role,
    doctorPartyId,
    permissions: user.permissions ?? null,
    canViewAllPatients:
      session.role === "doctor"
        ? Boolean(user.permissions?.canViewAllPatients) && liveCanViewAllPatients
        : (user.permissions?.canViewAllPatients ?? true) && liveCanViewPatients,
    canViewClinicFinance:
      (user.permissions?.canViewClinicFinance ?? session.role === "admin") &&
      liveCanViewClinicFinance,
    canViewOwnCommissions: user.permissions?.canViewOwnCommissions ?? true,
    canManageInventory:
      (session.role === "admin" || session.role === "reception") && liveCanManageInventory,
    todayISO,
    isDbConnected,
    sessionId: rawSessionId,
    conversationPatientId,
  };

  const latestUserMsg = incomingMessages[incomingMessages.length - 1]?.content || "";

  // تحميل وإنفاذ مفاتيح AQLAN PRIVATE AI الخادمية بعد التحقق من صحة الجلسة وسياق المريض
  const privateConfig = await loadPrivateAiConfig(isDbConnected);
  if (!privateConfig.aiAssistantEnabled) {
    return privateChatJson(
      {
        message: "خدمة الذكاء الاصطناعي غير مفعّلة في المركز حالياً. يمكن للمالك تفعيلها من شاشة الإعدادات > الذكاء الاصطناعي.",
      },
      { status: 503 },
    );
  }

  // 1) مسار المحادثة التوليدية الحرة (General Conversational AI) للأسئلة العامة والمفتوحة والهوية
  //    بدون إجبار السؤال على المرور بأداة إدارية جامدة!
  let sourceOrigin: AiAnswerSourceOrigin = "embedded_fallback";
  const generalTurn = await tryHandleGeneralConversation({
    query: latestUserMsg,
    context: assistantContext,
    history: incomingMessages,
    privateConfig,
  });

  // 2) إذا كان الطلب تشغيليًا للبرنامج أو سريريًا من محرك البروتوكولات المدمج عندما يكون النموذج الخاص غير متصل:
  let response: StructuredAiResponse;
  if (generalTurn && (generalTurn.sourceOrigin === "private_local_llm" || generalTurn.intent === "general_runtime_truth" || generalTurn.intent !== "clinical_general")) {
    response = generalTurn;
    sourceOrigin = generalTurn.sourceOrigin;
  } else {
    const superTurn = await tryExecuteSuperAgentTurn({
      query: latestUserMsg,
      context: assistantContext,
      history: incomingMessages,
      privateConfig,
    });
    if (superTurn) {
      response = superTurn;
      sourceOrigin = superTurn.toolsUsed && superTurn.toolsUsed.length > 0
        ? (superTurn.model?.includes(":") ? "private_local_llm" : "clinic_tools_local")
        : "embedded_fallback";
    } else {
      const legacyResp = await processAssistantQuery(
        latestUserMsg,
        assistantContext,
        incomingMessages,
      );
      // إرفاق الاستشهادات المرجعية المحلية إن وجدت للسؤال السريري
      if (generalTurn?.ragCitations && generalTurn.ragCitations.length > 0 && !legacyResp.answer.includes("مراجع مكتبة المركز")) {
        const citeBlock = `\n\n---\n📚 **مراجع مكتبة المركز المحلية (RAG):**\n${generalTurn.ragCitations.map((h) => `• ${h.citationLabel}`).join("\n")}`;
        response = { ...legacyResp, answer: `${legacyResp.answer}${citeBlock}` };
      } else {
        response = legacyResp;
      }
      sourceOrigin = response.toolsUsed && response.toolsUsed.length > 0 ? "clinic_tools_local" : "embedded_fallback";
    }
  }

  // Only a successful external response may attest to the actual serving provider.
  let externalProviderId: string | undefined;

  /* (AQLAN PRIVATE AI — الحاجز الخادمي الصارم للخصوصية)
     عندما يكون EXTERNAL_AI_ENABLED=false (الوضع الافتراضي PRIVATE MODE):
     يُمنع منعًا باتًا إجراء أي اتصال خارجي حتى لو وُجدت مفاتيح API محفوظة!
     وعند تفعيله صراحةً من المالك مستقبلًا:
     - تظل مشاركة بيانات المرضى (EXTERNAL_PATIENT_DATA_SHARING=false) محظورة دائمًا.
     - يُفصل تمامًا عن سياق المرضى وأدوات البرنامج وقاعدة البيانات وتاريخ المحادثات المحلية. */
  const clinicalCapability = clinicalCapabilityOf({
    role: session.role,
    doctorPartyId,
  });
  const externalAllowedByPrivatePolicy =
    privateConfig.externalAiEnabled &&
    (privateConfig.externalAiFallback || !privateConfig.explicitlyConfigured);
  const hasExternalProviderKey = externalAllowedByPrivatePolicy
    ? (settings.hasKey || await import("@/lib/ai-providers/registry")
        .then(({ hasEnabledRegistryProviderKey }) => hasEnabledRegistryProviderKey())
        .catch(() => false))
    : false;
  const clinicalExternalAllowed = hasExternalProviderKey && !privateConfig.explicitlyConfigured
    ? (await getSettingsSafe().catch(() => null))?.["ai.clinical_external"] === "true"
    : false;
  const plan = externalAllowedByPrivatePolicy
    ? externalConsultPlan({
        intent: response.intent,
        message: latestUserMsg,
        hasKey: hasExternalProviderKey,
        clinicalExternalAllowed,
        clinicalIdentity: clinicalCapability.ok,
      })
    : { kind: "none" as const };
  if (plan.kind === "clinical_blocked") {
    response = {
      ...response,
      warnings: [
        ...(response.warnings || []),
        plan.reason === "scope"
          ? CLINICAL_SCOPE_NOTICE
          : "الاستشارة السريرية النصية (دوائية/علاجية) متاحة للحسابات ذات الهوية السريرية — الرد أعلاه من المحرك المحلي ضمن صلاحياتك الإدارية.",
      ],
    };
  } else if (plan.kind === "clinical" || plan.kind === "administrative") {
    try {
      // Both external paths require the registered-name dictionary. On lookup failure,
      // the outer catch preserves the local response and sends nothing externally.
      const names = await personNameTokens();
      const sanitize = (content: string) => deIdentifyClinicalContext(
        stripPrivacyFormattingControls(redactPersonNames(content, names)),
      );
      // في وضع AQLAN PRIVATE AI الصريح: لا يُرسل سجل المحادثات المحلية للمزود الخارجي أبدًا
      const outboundMessages: AiChatMessage[] =
        plan.kind === "clinical" && !privateConfig.explicitlyConfigured
          ? [
              { role: "system", content: DENTAL_ASSISTANT_SYSTEM_PROMPT },
              ...incomingMessages.map((m) => ({ role: m.role, content: sanitize(m.content) })),
            ]
          : [
              { role: "system", content: ADMIN_ASSISTANT_SYSTEM_PROMPT },
              { role: "user", content: sanitize(latestUserMsg) },
            ];

      const cloudResult = await aiChat({
        messages: outboundMessages,
        maxTokens: plan.kind === "clinical" ? 1500 : 800,
        temperature: 0.3,
      });

      if (cloudResult.ok && cloudResult.content.trim()) {
        if ("providerId" in cloudResult && typeof cloudResult.providerId === "string"
          && /^[a-z0-9_-]{2,50}$/i.test(cloudResult.providerId) && cloudResult.providerId !== "none") {
          externalProviderId = cloudResult.providerId;
        }
        sourceOrigin = "external_provider_isolated";
        response = {
          ...response,
          answer: cloudResult.content.trim(),
          model: cloudResult.model,
          sourceType: "external_ai",
          latencyMs: cloudResult.latencyMs,
        };
      }
    } catch {
      // الاستمرار على رد المحرك المحلي عند فشل المزوّد
    }
  }

  // تسجيل تدقيق أمني للطلب
  try {
    await recordAudit({
      action: "ai.chat",
      entity: "ai_chat",
      entityId: String(user.id),
      entityLabel: `مساعد المركز: ${user.displayName || user.username}`,
      details: {
        role: session.role,
        intent: response.intent,
        toolsUsed: response.toolsUsed,
        sourceType: response.sourceType,
        model: response.model,
        ...(externalProviderId ? { providerId: externalProviderId } : {}),
        latencyMs: Date.now() - started,
      },
      actor: session.username,
      actorRole: session.role,
    });
  } catch {
    // فشل التدقيق لا يعطل خدمة المساعد
  }

  const sourceLabelAr =
    sourceOrigin === "private_local_llm"
      ? `🔒 محلي خاص (${response.model || privateConfig.activeLocalModel})`
      : sourceOrigin === "clinic_tools_local"
        ? "🏥 بيانات وأدوات المركز المحلية"
        : sourceOrigin === "external_provider_isolated"
          ? `🌐 مزود خارجي معزول (بلا بيانات مرضى)`
          : "🛡️ المحرك المحلي الاحتياطي (PRIVATE MODE)";

  return privateChatJson({
    ok: true,
    reply: response.answer, // للحفاظ على التوافق الرجعي
    ...response,
    sourceOrigin,
    sourceLabelAr,
    privateMode: !privateConfig.externalAiEnabled,
    ...(externalProviderId ? { providerId: externalProviderId } : {}),
    latencyMs: Date.now() - started,
  });
}
