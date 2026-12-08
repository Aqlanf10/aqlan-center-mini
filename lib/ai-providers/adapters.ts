/**
 * محولات بروتوكولات مزودي الذكاء الاصطناعي (AI Provider Protocol Adapters)
 *
 * تنفذ معمارية المحولات (Adapter Pattern) بحيث لا يعرف البوت أسماء الشركات
 * بل يتعامل مع واجهات بروتوكول موحدة.
 */

import type { AiChatMessage, AiChatResult, AiTestOutcome } from "../ai";
import { sanitizeForPrivacy } from "../ai";
import { providerFailureCategory, sanitizeProviderDetail } from "../redact";
import { decryptSecret } from "../secretbox";
import { assertSafeOutboundUrl, sanitizeCustomHeaders } from "../safe-outbound-url";
import type { AIProviderAdapter, AiProviderConfig, AiProtocolType } from "./types";

// Provider error bodies may echo opaque credentials that have no recognizable prefix.
function safeAdapterDetail(raw: unknown, apiKey: string, customHeaders: AiProviderConfig["customHeaders"]): string | null {
  // Custom headers can contain arbitrary credentials; their provider error text is not safe evidence.
  if (typeof raw !== "string" || Object.keys(customHeaders ?? {}).length > 0) return null;
  if (apiKey) {
    if (raw.includes(apiKey)) return null;
    // Gemini can transport the key in an encoded query parameter.
    try {
      if (raw.includes(encodeURIComponent(apiKey))) return null;
    } catch {
      return null;
    }
  }
  return sanitizeProviderDetail(raw);
}

// Fetch treats header names case-insensitively. Reject ambiguous transport
// headers before network I/O rather than merging custom and managed values.
export function hasCustomHeaderConflict(
  headers: Record<string, string>,
  protocol: AiProtocolType,
  organizationId?: string | null,
): boolean {
  const managed = protocol === "anthropic-compatible"
    ? ["content-type", "x-api-key", "anthropic-version"]
    : protocol === "google-gemini"
      ? ["content-type", "x-goog-api-key"]
      : ["authorization", "content-type", ...(organizationId ? ["openai-organization"] : [])];
  const seen = new Set(managed);
  for (const rawName of Object.keys(headers)) {
    const name = rawName.trim().toLowerCase();
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

const CUSTOM_HEADER_CONFLICT = "ترويسات المزود المخصصة تتعارض مع ترويسات يديرها النظام أو تحتوي أسماء مكررة.";

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

// One classification for the probe and the actual request. An official host
// with a wrong path, query, fragment, scheme or port is a configuration error,
// not a third-party compatible provider eligible for a weaker probe.
function classifyOpenAiEndpoint(targetUrl: string, path: string): "direct" | "compatible" | "invalid" {
  const url = new URL(targetUrl);
  // A DNS absolute name denotes the same host; do not let its trailing dot
  // select the less strict compatible-provider contract.
  if (url.hostname.replace(/\.$/, "") !== "api.openai.com") return "compatible";
  return url.href === `https://api.openai.com${path}` ? "direct" : "invalid";
}

const INVALID_OPENAI_ENDPOINT = "عنوان OpenAI الرسمي لا يطابق مسار البروتوكول المحدد.";

/**
 * (P2/S7) بوابة SSRF الموحدة قبل كل نداء صادر: البنية + السياسة + DNS،
 * وترويسات المزود المخصصة معقّمة. لا محول ينسج fetch خارجها.
 * الفشل هنا رسالة مستخدم عربية (تظهر في اختبار الاتصال) لا استثناء.
 *
 * حين يُحقن fetchImpl فالمتصل يتحكم بالنقل (اختبار) — فحص DNS الحي يتخطاه
 * (بيئة الاختبار بلا شبكة أصلاً)، ويبقى فحص البنية والسياسة كاملاً: localhost
 * والمدى الخاص والبروتوكولات مقيدة حتى في الاختبارات. فحص DNS نفسه له
 * اختباراته المخصصة بحاقن resolveDns في ملف SSRF.
 */
async function guardOutbound(
  targetUrl: string,
  config: AiProviderConfig,
  options?: { fetchImpl?: typeof fetch },
): Promise<{ error: string } | { headers: Record<string, string> }> {
  const isProduction = process.env.NODE_ENV === "production";
  const outbound = await assertSafeOutboundUrl(targetUrl, {
    isProduction,
    ...(options?.fetchImpl ? { resolveDns: async () => ["203.0.113.10"] } : {}),
  });
  if (!outbound.ok) {
    return { error: `عنوان المزود مرفوض أمنيًا: ${outbound.reason ?? "غير صالح"}` };
  }
  const headerCheck = sanitizeCustomHeaders(config.customHeaders);
  if (!headerCheck.ok) {
    return { error: `ترويسات المزود مرفوضة: ${headerCheck.reason ?? "غير صالحة"}` };
  }
  return { headers: headerCheck.headers };
}

// ─── 1. محول OpenAI المتوافق (OpenAI, GLM, DeepSeek, Groq, Ollama) ─────────────

export class OpenAiCompatibleAdapter implements AIProviderAdapter {
  protocol: AiProtocolType = "openai-compatible";

  async chat(
    options: {
      messages: AiChatMessage[];
      maxTokens?: number;
      temperature?: number;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
      requireResponseModel?: boolean;
    },
    config: AiProviderConfig,
  ): Promise<AiChatResult> {
    const started = Date.now();
    if (!config.apiKeyEnc && !config.baseUrl.includes("localhost") && !config.baseUrl.includes("127.0.0.1")) {
      return { ok: false, content: "", model: config.model, latencyMs: 0, error: "لا يوجد مفتاح محفوظ للمزود." };
    }

    let apiKey = "";
    if (config.apiKeyEnc) {
      try {
        apiKey = decryptSecret(config.apiKeyEnc);
      } catch {
        return { ok: false, content: "", model: config.model, latencyMs: 0, error: "تعذر فك تشفير المفتاح — أعد إدخاله." };
      }
    }

    const messages = options.messages.map((m) => ({
      ...m,
      content: m.role === "system" ? m.content : sanitizeForPrivacy(m.content),
    }));

    const endpoint = config.apiEndpoint || "/chat/completions";
    const targetUrl = joinUrl(config.baseUrl, endpoint);

    /* (P2/S7) لا fetch واحد يخرج قبل بوابة SSRF — redirect: "error" معه:
       تحويل المزود إلى مضيف آخر = وجهة لم تُتحقق، فنرفضها لا نتبعها. */
    const guard = await guardOutbound(targetUrl, config, options);
    if ("error" in guard) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: guard.error };
    }

    if (hasCustomHeaderConflict(guard.headers, "openai-compatible", config.organizationId)) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: CUSTOM_HEADER_CONFLICT };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...(config.organizationId ? { "OpenAI-Organization": config.organizationId } : {}),
      ...guard.headers,
    };

    const doFetch = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? config.timeoutMs ?? 30000;

    try {
      // Match the official endpoint, not the provider label or a lookalike host.
      // Third-party compatible APIs need not implement the store parameter.
      const endpointKind = classifyOpenAiEndpoint(targetUrl, "/v1/chat/completions");
      if (endpointKind === "invalid") {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: INVALID_OPENAI_ENDPOINT };
      }
      const directOpenAi = endpointKind === "direct";
      const response = await doFetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          messages,
          // Official OpenAI uses the current token parameter for chats as well as
          // probes. Reasoning families can reject custom sampling settings;
          // retain the configured temperature for other models and providers.
          ...(directOpenAi
            ? { max_completion_tokens: options.maxTokens ?? (options.requireResponseModel ? 256 : config.maxTokens ?? 1024),
                ...(options.requireResponseModel || /^(?:o\d+(?:-|$)|gpt-[56](?:[.-]|$))/i.test(config.model)
                  ? {} : { temperature: options.temperature ?? config.temperature ?? 0.2 }) }
            : { max_tokens: options.maxTokens ?? config.maxTokens ?? 1024,
                temperature: options.temperature ?? config.temperature ?? 0.2 }),
          ...(directOpenAi ? { store: false } : {}),
          stream: false,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });

      const payload = (await response.json().catch(() => null)) as { error?: { message?: string }; message?: string; model?: string; choices?: { finish_reason?: string; message?: { content?: string; refusal?: string | null } }[] } | null;

      if (!response.ok) {
        /* (P2-FIX-4) تفصيلة المزود الخام تُعقَّم: بريئة ⇒ ملخص مُقيَّد،
           حاملة سرّ/مسار/رابط ⇒ التصنيف الآمن العام — لا رسالة خام. */
        const detail = safeAdapterDetail(payload?.error?.message ?? payload?.message, apiKey, config.customHeaders);
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: `رفض المزوّد (${config.name}): ${providerFailureCategory(response.status)}${detail ? ` — ${detail}` : ""}` };
      }

      const choice = payload?.choices?.[0];
      // A direct OpenAI clinical chat must satisfy the same completion contract as
      // the probe. Partial or refused text must not be presented as a successful answer.
      // Compatible third-party providers may use a different response contract.
      const requireCompleteResponse = directOpenAi || options.requireResponseModel;
      if (requireCompleteResponse && (payload?.error != null || choice?.finish_reason !== "stop"
        || choice.message?.refusal != null || typeof choice.message?.content !== "string")) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: "لم يكتمل رد OpenAI بنهاية طبيعية أو تضمن رفضًا." };
      }
      const content = choice?.message?.content ?? "";
      if (!content.trim()) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: `أعاد المزود (${config.name}) ناتجاً فارغاً.` };
      }

      const responseModel = typeof payload?.model === "string" ? payload.model.trim() : "";
      if (requireCompleteResponse && !responseModel) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: "لم يحدد رد OpenAI النموذج الذي نفذ الطلب." };
      }
      if (responseModel && (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(responseModel)
        || sanitizeProviderDetail(responseModel) !== responseModel
        || (apiKey.length > 0 && responseModel.includes(apiKey))
        || Object.values(guard.headers).some(value => value.trim().length > 0 && responseModel.includes(value.trim())))) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: "أعاد المزود معرّف نموذج غير صالح." };
      }
      return { ok: true, content, model: responseModel || config.model, latencyMs: Date.now() - started };
    } catch (err) {
      const isTimeout = err instanceof Error
        && (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
      const detail = isTimeout ? null : safeAdapterDetail(err instanceof Error ? err.message : undefined, apiKey, config.customHeaders);
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: isTimeout
        ? `انتهت مهلة الاتصال بـ (${config.name}).${detail ? ` — ${detail}` : ""}`
        : `تعذر الاتصال بـ (${config.name}).${detail ? ` — ${detail}` : ""}` };
    }
  }

  async testConnection(config: AiProviderConfig, fetchImpl?: typeof fetch): Promise<AiTestOutcome> {
    let directOpenAi = false;
    try {
      const endpointKind = classifyOpenAiEndpoint(joinUrl(config.baseUrl, config.apiEndpoint || "/chat/completions"), "/v1/chat/completions");
      if (endpointKind === "invalid") return { ok: false, message: INVALID_OPENAI_ENDPOINT, latencyMs: 0 };
      directOpenAi = endpointKind === "direct";
    } catch {
      return { ok: false, message: "عنوان المزود غير صالح.", latencyMs: 0 };
    }
    const result = await this.chat(
      {
        messages: directOpenAi
          ? [{ role: "user", content: "Reply with READY only." }]
          : [
            { role: "system", content: "أداة فحص اتصال. أجب بكلمة واحدة فقط: جاهز." },
            { role: "user", content: "فحص" },
          ],
        maxTokens: directOpenAi ? 256 : 16,
        temperature: 0,
        timeoutMs: 15000,
        fetchImpl,
        requireResponseModel: directOpenAi,
      },
      config,
    );

    if (directOpenAi && result.ok && result.content.trim() !== "READY") {
      return { ok: false, message: "لم يُعد OpenAI علامة التحقق المطلوبة READY.", latencyMs: result.latencyMs };
    }
    return {
      ok: result.ok,
      message: result.ok
        ? directOpenAi
          ? `الاتصال ناجح بـ OpenAI — النموذج ${result.model} (${result.latencyMs} م.ث)`
          : `نجح اختبار المزود المتوافق ${config.name} — ليس إثباتًا لاتصال مباشر بـ OpenAI.`
        : (result.error ?? "فشل الاتصال بالمزود."),
      latencyMs: result.latencyMs,
    };
  }
}

// ─── 2. محول Anthropic Claude (Messages API) ──────────────────────────────────

export class AnthropicCompatibleAdapter implements AIProviderAdapter {
  protocol: AiProtocolType = "anthropic-compatible";

  async chat(
    options: {
      messages: AiChatMessage[];
      maxTokens?: number;
      temperature?: number;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
    },
    config: AiProviderConfig,
  ): Promise<AiChatResult> {
    const started = Date.now();
    if (!config.apiKeyEnc) {
      return { ok: false, content: "", model: config.model, latencyMs: 0, error: "لا يوجد مفتاح محفوظ لمزود Anthropic." };
    }

    let apiKey = "";
    try {
      apiKey = decryptSecret(config.apiKeyEnc);
    } catch {
      return { ok: false, content: "", model: config.model, latencyMs: 0, error: "تعذر فك تشفير المفتاح." };
    }

    // Anthropic يفصل نصوص الـ system في حقل مستقل
    let systemPrompt = "";
    const anthropicMessages: Array<{ role: "user" | "assistant"; content: string }> = [];

    for (const m of options.messages) {
      if (m.role === "system") {
        systemPrompt += (systemPrompt ? "\n" : "") + m.content;
      } else {
        anthropicMessages.push({
          role: m.role,
          content: sanitizeForPrivacy(m.content),
        });
      }
    }

    const endpoint = config.apiEndpoint || "/v1/messages";
    const targetUrl = joinUrl(config.baseUrl, endpoint);

    const guard = await guardOutbound(targetUrl, config, options);
    if ("error" in guard) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: guard.error };
    }

    if (hasCustomHeaderConflict(guard.headers, "anthropic-compatible")) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: CUSTOM_HEADER_CONFLICT };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      ...guard.headers,
    };

    const doFetch = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? config.timeoutMs ?? 30000;

    try {
      const response = await doFetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          system: systemPrompt || undefined,
          messages: anthropicMessages,
          max_tokens: options.maxTokens ?? config.maxTokens ?? 1024,
          temperature: options.temperature ?? config.temperature ?? 0.2,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });

      const payload = (await response.json().catch(() => null)) as { error?: { message?: string }; content?: { text?: string }[] } | null;

      if (!response.ok) {
        /* (P2-FIX-4) تعقيم تفصيلة المزود الخام قبل أي خروج أو تخزين. */
        const detail = safeAdapterDetail(payload?.error?.message, apiKey, config.customHeaders);
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: `رفض Anthropic: ${providerFailureCategory(response.status)}${detail ? ` — ${detail}` : ""}` };
      }

      const content = payload?.content?.[0]?.text ?? "";
      if (!content.trim()) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: "أعاد Anthropic ناتجاً فارغاً." };
      }

      return { ok: true, content, model: config.model, latencyMs: Date.now() - started };
    } catch (err) {
      const isTimeout = err instanceof Error
        && (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
      const detail = isTimeout ? null : safeAdapterDetail(err instanceof Error ? err.message : undefined, apiKey, config.customHeaders);
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: isTimeout
        ? `انتهت مهلة الاتصال بـ Anthropic.${detail ? ` — ${detail}` : ""}`
        : `تعذر الاتصال بـ Anthropic.${detail ? ` — ${detail}` : ""}` };
    }
  }

  async testConnection(config: AiProviderConfig, fetchImpl?: typeof fetch): Promise<AiTestOutcome> {
    const result = await this.chat(
      {
        messages: [{ role: "user", content: "فحص اتصال، أجب بكلمة: جاهز." }],
        maxTokens: 16,
        timeoutMs: 15000,
        fetchImpl,
      },
      config,
    );

    return {
      ok: result.ok,
      message: result.ok
        ? `الاتصال ناجح بـ ${config.name} — النموذج ${result.model} (${result.latencyMs} م.ث)`
        : (result.error ?? "فشل الاتصال بالمزود."),
      latencyMs: result.latencyMs,
    };
  }
}

// ─── 3. محول Google Gemini API ────────────────────────────────────────────────

export class GoogleGeminiAdapter implements AIProviderAdapter {
  protocol: AiProtocolType = "google-gemini";

  async chat(
    options: {
      messages: AiChatMessage[];
      maxTokens?: number;
      temperature?: number;
      timeoutMs?: number;
      fetchImpl?: typeof fetch;
    },
    config: AiProviderConfig,
  ): Promise<AiChatResult> {
    const started = Date.now();
    if (!config.apiKeyEnc) {
      return { ok: false, content: "", model: config.model, latencyMs: 0, error: "لا يوجد مفتاح محفوظ لمزود Gemini." };
    }

    let apiKey = "";
    try {
      apiKey = decryptSecret(config.apiKeyEnc);
    } catch {
      return { ok: false, content: "", model: config.model, latencyMs: 0, error: "تعذر فك تشفير المفتاح." };
    }

    let systemInstruction = "";
    const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];

    for (const m of options.messages) {
      if (m.role === "system") {
        systemInstruction += (systemInstruction ? "\n" : "") + m.content;
      } else {
        contents.push({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: sanitizeForPrivacy(m.content) }],
        });
      }
    }

    let endpoint = config.apiEndpoint?.trim()
      ? config.apiEndpoint.trim()
      : `/v1beta/models/${config.model}:generateContent`;
    if (!endpoint.includes("key=")) {
      endpoint += (endpoint.includes("?") ? "&" : "?") + `key=${encodeURIComponent(apiKey)}`;
    }
    const targetUrl = joinUrl(config.baseUrl, endpoint);

    const guard = await guardOutbound(targetUrl, config, options);
    if ("error" in guard) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: guard.error };
    }

    if (hasCustomHeaderConflict(guard.headers, "google-gemini")) {
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: CUSTOM_HEADER_CONFLICT };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-goog-api-key": apiKey,
      ...guard.headers,
    };

    const doFetch = options.fetchImpl ?? fetch;
    const timeoutMs = options.timeoutMs ?? config.timeoutMs ?? 30000;

    try {
      const response = await doFetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          contents,
          systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
          generationConfig: {
            maxOutputTokens: options.maxTokens ?? config.maxTokens ?? 1024,
            temperature: options.temperature ?? config.temperature ?? 0.2,
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });

      const payload = (await response.json().catch(() => null)) as { error?: { message?: string }; candidates?: { content?: { parts?: { text?: string }[] } }[] } | null;

      if (!response.ok) {
        /* (P2-FIX-4) تعقيم تفصيلة المزود الخام قبل أي خروج أو تخزين. */
        const detail = safeAdapterDetail(payload?.error?.message, apiKey, config.customHeaders);
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: `رفض Gemini: ${providerFailureCategory(response.status)}${detail ? ` — ${detail}` : ""}` };
      }

      const content = payload?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
      if (!content.trim()) {
        return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: "أعاد Gemini ناتجاً فارغاً." };
      }

      return { ok: true, content, model: config.model, latencyMs: Date.now() - started };
    } catch (err) {
      const isTimeout = err instanceof Error
        && (err.name === "TimeoutError" || err.name === "AbortError" || /timeout|aborted/i.test(err.message));
      const detail = isTimeout ? null : safeAdapterDetail(err instanceof Error ? err.message : undefined, apiKey, config.customHeaders);
      return { ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error: isTimeout
        ? `انتهت مهلة الاتصال بـ Gemini.${detail ? ` — ${detail}` : ""}`
        : `تعذر الاتصال بـ Gemini.${detail ? ` — ${detail}` : ""}` };
    }
  }

  async testConnection(config: AiProviderConfig, fetchImpl?: typeof fetch): Promise<AiTestOutcome> {
    const result = await this.chat(
      {
        messages: [{ role: "user", content: "فحص اتصال، أجب بكلمة: جاهز." }],
        maxTokens: 16,
        timeoutMs: 15000,
        fetchImpl,
      },
      config,
    );

    return {
      ok: result.ok,
      message: result.ok
        ? `الاتصال ناجح بـ ${config.name} — النموذج ${result.model} (${result.latencyMs} م.ث)`
        : (result.error ?? "فشل الاتصال بالمزود."),
      latencyMs: result.latencyMs,
    };
  }
}


/** OpenAI Responses uses a different wire format from Chat Completions. */
export class OpenAiResponsesAdapter implements AIProviderAdapter {
  protocol: AiProtocolType = "openai-responses";

  async chat(options: Parameters<AIProviderAdapter["chat"]>[0], config: AiProviderConfig): Promise<AiChatResult> {
    const started = Date.now();
    const fail = (error: string): AiChatResult => ({
      ok: false, content: "", model: config.model, latencyMs: Date.now() - started, error,
    });
    if (!config.apiKeyEnc) return fail("لا يوجد مفتاح محفوظ لمزود OpenAI.");
    let apiKey: string;
    try {
      apiKey = decryptSecret(config.apiKeyEnc);
    } catch {
      return fail("تعذر فك تشفير المفتاح.");
    }
    const targetUrl = joinUrl(config.baseUrl, config.apiEndpoint || "/responses");
    try {
      if (classifyOpenAiEndpoint(targetUrl, "/v1/responses") === "invalid") return fail(INVALID_OPENAI_ENDPOINT);
    } catch {
      return fail("عنوان المزود غير صالح.");
    }
    const guard = await guardOutbound(targetUrl, config, options);
    if ("error" in guard) return fail(guard.error);
    if (hasCustomHeaderConflict(guard.headers, "openai-responses", config.organizationId)) return fail(CUSTOM_HEADER_CONFLICT);
    const input = options.messages.map((m) => ({
      role: m.role === "system" ? "developer" : m.role,
      content: m.role === "system" ? m.content : sanitizeForPrivacy(m.content),
    }));
    try {
      const response = await (options.fetchImpl ?? fetch)(targetUrl, {
        method: "POST",
        headers: {
          ...guard.headers,
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
          ...(config.organizationId ? { "OpenAI-Organization": config.organizationId } : {}),
        },
        body: JSON.stringify({
          model: config.model, input, store: false, stream: false,
          max_output_tokens: Math.max(16, options.maxTokens ?? config.maxTokens ?? 1024),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? config.timeoutMs ?? 30000),
      });
      const payload = await response.json().catch(() => null) as {
        status?: string; model?: string; error?: { message?: string };
        output?: Array<{ type?: string; role?: string; status?: string; content?: Array<{ type?: string; text?: string }> }>;
      } | null;
      if (!response.ok) {
        const detail = safeAdapterDetail(payload?.error?.message, apiKey, config.customHeaders);
        return fail(`رفض OpenAI: ${providerFailureCategory(response.status)}${detail ? ` — ${detail}` : ""}`);
      }
      if (payload?.status !== "completed" || payload.error) return fail("لم يكتمل رد OpenAI.");
      const messages = (Array.isArray(payload.output) ? payload.output : [])
        .filter((item) => item?.type === "message" && item.role === "assistant");
      // A refusal or incomplete assistant message must not be hidden by a separate READY text part.
      if (messages.some((item) => item.status !== "completed"
        || (Array.isArray(item.content) && item.content.some((part) => part?.type === "refusal")))) {
        return fail("تضمن رد OpenAI رفضًا أو رسالة غير مكتملة.");
      }
      const content = messages
        .flatMap((item) => Array.isArray(item.content) ? item.content : [])
        .filter((part) => part?.type === "output_text" && typeof part.text === "string")
        .map((part) => part.text ?? "").join("\n").trim();
      if (!content) return fail("أعاد OpenAI ناتجاً فارغاً.");
      // Never present the requested model as verified response metadata.
      if (typeof payload.model !== "string" || !payload.model.trim()) {
        return fail("لم يحدد رد OpenAI النموذج الذي نفذ الطلب.");
      }
      // The returned model is untrusted metadata persisted in connection evidence.
      // Accept bounded identifier syntax only, and never echo the saved credential.
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(payload.model)
        || sanitizeProviderDetail(payload.model) !== payload.model
        || (apiKey.length > 0 && payload.model.includes(apiKey))
        // Provider metadata may echo an opaque credential from an allowed custom header.
        || Object.values(guard.headers).some((value) => value.trim().length > 0
          && payload.model!.includes(value.trim()))) {
        return fail("أعاد OpenAI معرّف نموذج غير صالح.");
      }
      return { ok: true, content, model: payload.model, latencyMs: Date.now() - started };
    } catch {
      return fail("تعذر الاتصال بـ OpenAI أو انتهت المهلة.");
    }
  }

  async testConnection(config: AiProviderConfig, fetchImpl?: typeof fetch): Promise<AiTestOutcome> {
    const result = await this.chat({
      messages: [{ role: "user", content: "Reply with READY only." }],
      maxTokens: 256,
      timeoutMs: 20000,
      fetchImpl,
    }, config);
    if (!result.ok || result.content.trim() !== "READY") {
      return {
        ok: false,
        message: result.error ?? "لم يُعد المزود علامة التحقق المطلوبة READY.",
        latencyMs: result.latencyMs,
      };
    }
    // The wire protocol alone is not proof of a direct OpenAI connection.
    const directOpenAi = classifyOpenAiEndpoint(joinUrl(config.baseUrl, config.apiEndpoint || "/responses"), "/v1/responses") === "direct";
    return {
      ok: true,
      message: directOpenAi
        ? `الاتصال ناجح بـ OpenAI — النموذج ${result.model}`
        : `نجح اختبار مزود متوافق مع Responses — النموذج ${result.model} (ليس اتصالاً مباشراً بـ OpenAI)`,
      latencyMs: result.latencyMs,
    };
  }
}

// ─── مصفوفة موحدة للمحولات ───────────────────────────────────────────────────

export function getProviderAdapter(protocolType: AiProtocolType): AIProviderAdapter {
  switch (protocolType) {
    case "anthropic-compatible":
      return new AnthropicCompatibleAdapter();
    case "google-gemini":
      return new GoogleGeminiAdapter();
    case "openai-responses":
      return new OpenAiResponsesAdapter();
    case "openai-compatible":
    case "custom-http":
    default:
      return new OpenAiCompatibleAdapter();
  }
}
