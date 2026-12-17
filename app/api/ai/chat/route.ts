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
import { dbTodayISO } from "@/lib/reports";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { AI_CHAT_BODY_LIMIT_BYTES, AI_CHAT_RATE_LIMIT } from "@/lib/security-limits";
import { consumeSecurityLimit } from "@/lib/security-rate-limit";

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

  const hasPermission = canUseAiChat(session.role, user.permissions);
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
        message: "خدمة الذكاء الاصطناعي غير مفعّلة في المركز حالياً. يمكن للمدير تفعيلها من شاشة الإعدادات > الذكاء الاصطناعي.",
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

  const assistantContext: AiToolContext = {
    userId: user.id,
    username: session.username,
    role: session.role as Role,
    doctorPartyId,
    permissions: user.permissions ?? null,
    canViewAllPatients: user.permissions?.canViewAllPatients ?? (session.role !== "doctor"),
    canViewClinicFinance: user.permissions?.canViewClinicFinance ?? session.role === "admin",
    canViewOwnCommissions: user.permissions?.canViewOwnCommissions ?? true,
    canManageInventory: session.role === "admin" || session.role === "reception",
    todayISO,
    isDbConnected,
    sessionId: rawSessionId,
    conversationPatientId,
  };

  const latestUserMsg = incomingMessages[incomingMessages.length - 1]?.content || "";

  // تنفيذ المعالجة عبر الوكيل الذكي المتكامل (النموذج المحلي + المخطط المركّب + الذاكرة)
  // مع الإبقاء التام على محرك الاستعلامات الداخلي الأصلي كمسار احتياطي متوافق رجعياً
  let response: StructuredAiResponse =
    (await tryExecuteSuperAgentTurn({
      query: latestUserMsg,
      context: assistantContext,
      history: incomingMessages,
    })) ??
    (await processAssistantQuery(
      latestUserMsg,
      assistantContext,
      incomingMessages,
    ));

  // Only a successful external response may attest to the actual serving provider.
  let externalProviderId: string | undefined;

  /* (P2-11 — قرار المالك) المزوّد الخارجي: Claude للمهام الإدارية فقط.
     القرار كله في externalConsultPlan (lib/ai-scope):
     - إداري (تشغيل العيادة): رسالة المستخدم الأخيرة وحدها بعد إزالة الهوية — لا سجلّ قد
       يحمل نصًّا سريريًّا سابقًا، ولا بيانات من قاعدة المركز.
     - سريري: لا يخرج إلا بتفعيل `ai.clinical_external` صراحةً، ولحامل هويةٍ سريرية
       ثابتة (مراجعة P0) — وإلا فالرد من المحرك المحلي مع تنبيهٍ لا يمر صامتًا.
     وحدّ الثقة الخارجي (P0.4) كما هو: ردّ المزوّد مشورةٌ نصية فقط؛ لا يُستخرج منه JSON
     ولا تُنفّذ منه أداة. */
  const clinicalCapability = clinicalCapabilityOf({
    role: session.role,
    doctorPartyId,
  });
  // Keys saved in the provider registry need not exist in the legacy ai_settings row.
  // Reading readiness here does not change the external scope decision below.
  const hasExternalProviderKey = settings.hasKey || await import("@/lib/ai-providers/registry")
    .then(({ hasEnabledRegistryProviderKey }) => hasEnabledRegistryProviderKey())
    .catch(() => false);
  const clinicalExternalAllowed = hasExternalProviderKey
    ? (await getSettingsSafe().catch(() => null))?.["ai.clinical_external"] === "true"
    : false;
  const plan = externalConsultPlan({
    intent: response.intent,
    message: latestUserMsg,
    hasKey: hasExternalProviderKey,
    clinicalExternalAllowed,
    clinicalIdentity: clinicalCapability.ok,
  });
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
      // Name matching needs both joined forms and the original fragments around
      // formatting controls. Strip the controls afterwards, before structured
      // identifiers (patient numbers, email and phone) are redacted.
      const sanitize = (content: string) => deIdentifyClinicalContext(
        stripPrivacyFormattingControls(redactPersonNames(content, names)),
      );
      const outboundMessages: AiChatMessage[] = plan.kind === "clinical"
        ? [
          { role: "system", content: DENTAL_ASSISTANT_SYSTEM_PROMPT },
          // تعقيم كامل سجل المحادثة قبل إرساله — ورسائل system من العميل أُسقطت أصلًا (P0.5).
          ...incomingMessages.map((m) => ({ role: m.role, content: sanitize(m.content) })),
        ]
        : [
          { role: "system", content: ADMIN_ASSISTANT_SYSTEM_PROMPT },
          // أسماء المسجّلين في المركز تُقنَّع أولًا، ثم الهواتف والأرقام والبريد.
          // Fail closed: an unavailable name dictionary must never be treated as empty.
          // The outer catch retains the local response without calling the external provider.
          { role: "user", content: sanitize(latestUserMsg) },
        ];

      const cloudResult = await aiChat({
        messages: outboundMessages,
        maxTokens: plan.kind === "clinical" ? 1500 : 800,
        temperature: 0.3,
      });

      if (cloudResult.ok && cloudResult.content.trim()) {
        // aiChat delegates to the registry here; do not infer provider from model or settings.
        if ("providerId" in cloudResult && typeof cloudResult.providerId === "string"
          && /^[a-z0-9_-]{2,50}$/i.test(cloudResult.providerId) && cloudResult.providerId !== "none") {
          externalProviderId = cloudResult.providerId;
        }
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

  return privateChatJson({
    ok: true,
    reply: response.answer, // للحفاظ على التوافق الرجعي
    ...response,
    ...(externalProviderId ? { providerId: externalProviderId } : {}),
    latencyMs: Date.now() - started,
  });
}
