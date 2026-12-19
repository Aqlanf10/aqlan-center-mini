/**
 * عميل الاستدلال المحلي (Local LLM Inference Client — Ollama / llama.cpp / OpenAI-compatible)
 *
 * يدعم:
 * 1. استدعاء الأدوات المهيكل (Native Function / Tool Calling) وفق مخططات الأدوات المصرح بها فقط.
 * 2. المخرجات المهيكلة (Structured JSON Output) لتخطيط المهام المركّبة.
 * 3. التضمينات الدلالية المحلية (Local Embeddings) عند توفر نموذج embeddings.
 * 4. فحص الجاهزية (Health Probe) مع قياس زمن الاستجابة وعدد الرموز.
 *
 * ملاحظة أمنية (المادة 214 + P0.4):
 * مخرجات النموذج المحلي تُعدّ «مقترح تخطيط/استدعاء» فقط — كل أداة يختارها النموذج
 * تمر إلزاميًا عبر `executeAiTool` (الصلاحيات + BOLA + التحقق + التأكيد الموقّع HMAC).
 * لا يُسمح للنموذج أبدًا بتنفيذ SQL أو أوامر نظام.
 */

import { resolveLocalLlmConfig, type LocalLlmConfig } from "./config";

export interface LocalLlmToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, { type: string; description: string; enum?: string[] }>;
      required?: string[];
    };
  };
}

export interface LocalLlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  name?: string;
}

export interface ProposedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface LocalLlmPlanResult {
  ok: boolean;
  model: string;
  runtime: string;
  latencyMs: number;
  content: string;
  toolCalls: ProposedToolCall[];
  error?: string;
}

export interface LocalLlmProbeResult {
  available: boolean;
  configured: boolean;
  runtime?: string;
  model?: string;
  topology?: string;
  latencyMs: number;
  installedModels?: string[];
  reason: string;
}

function buildHeaders(config: LocalLlmConfig): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
  };
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * استخراج مقترحات الأدوات بأمان من JSON منظم إن لم يرجع النموذج حقل tool_calls الأصلي.
 */
export function parseStructuredPlanJson(text: string): {
  toolCalls: ProposedToolCall[];
  answer?: string;
} {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith("{")) return { toolCalls: [] };
  try {
    const obj = JSON.parse(candidate) as Record<string, unknown>;
    const rawCalls = Array.isArray(obj.tool_calls)
      ? obj.tool_calls
      : Array.isArray(obj.steps)
        ? obj.steps
        : [];
    const toolCalls: ProposedToolCall[] = [];
    for (const item of rawCalls.slice(0, 6)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.tool === "string"
        ? rec.tool
        : typeof rec.name === "string"
          ? rec.name
          : "";
      if (!name || !/^[a-z0-9_]{2,64}$/i.test(name)) continue;
      const args = safeParseJsonObject(rec.arguments ?? rec.params ?? {});
      toolCalls.push({ name, arguments: args });
    }
    const answer = typeof obj.answer === "string" ? obj.answer.trim() : undefined;
    return { toolCalls, answer };
  } catch {
    return { toolCalls: [] };
  }
}

/**
 * فحص توفر خادم النموذج المحلي (Ollama أو llama.cpp) بدون كشف أي سر.
 */
export async function probeLocalLlm(options?: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<LocalLlmProbeResult> {
  const started = Date.now();
  const resolved = resolveLocalLlmConfig(options?.env);
  if (!resolved.ok || !resolved.config) {
    return {
      available: false,
      configured: false,
      latencyMs: Date.now() - started,
      reason: resolved.reason ?? "النموذج المحلي غير مهيأ.",
    };
  }
  const config = resolved.config;
  const doFetch = options?.fetchImpl ?? fetch;
  const rootBase = config.baseUrl.replace(/\/v1\/?$/, "");
  const healthUrl =
    config.runtime === "ollama"
      ? `${rootBase}/api/tags`
      : `${rootBase}/v1/models`;

  try {
    const res = await doFetch(healthUrl, {
      method: "GET",
      headers: buildHeaders(config),
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(5000, config.timeoutMs)),
    });
    if (!res.ok) {
      return {
        available: false,
        configured: true,
        runtime: config.runtime,
        model: config.model,
        topology: config.topology,
        latencyMs: Date.now() - started,
        reason: `خادم النموذج المحلي أعاد حالة HTTP ${res.status}.`,
      };
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const installedModels: string[] = [];
    if (Array.isArray(body?.models)) {
      for (const m of body.models) {
        if (m && typeof m === "object" && typeof (m as Record<string, unknown>).name === "string") {
          installedModels.push(String((m as Record<string, unknown>).name));
        }
      }
    } else if (Array.isArray(body?.data)) {
      for (const m of body.data) {
        if (m && typeof m === "object" && typeof (m as Record<string, unknown>).id === "string") {
          installedModels.push(String((m as Record<string, unknown>).id));
        }
      }
    }
    return {
      available: true,
      configured: true,
      runtime: config.runtime,
      model: config.model,
      topology: config.topology,
      latencyMs: Date.now() - started,
      installedModels,
      reason: "خادم النموذج المحلي متصل وجاهز.",
    };
  } catch {
    return {
      available: false,
      configured: true,
      runtime: config.runtime,
      model: config.model,
      topology: config.topology,
      latencyMs: Date.now() - started,
      reason: "تعذّر الوصول إلى خادم النموذج المحلي — يعمل المحرك الهجين الداخلي تلقائيًا.",
    };
  }
}

/**
 * استدعاء النموذج المحلي لتوليد خطة أدوات أو صياغة رد منظم.
 * يعيد ok:false بهدوء عند عدم التهيئة أو انقطاع الخادم المحلي ليُكمل المسار الاحتياطي.
 */
export async function callLocalLlmWithTools(options: {
  messages: LocalLlmMessage[];
  tools?: LocalLlmToolSchema[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<LocalLlmPlanResult> {
  const started = Date.now();
  const resolved = resolveLocalLlmConfig(options.env);
  if (!resolved.ok || !resolved.config) {
    return {
      ok: false,
      model: "none",
      runtime: "none",
      latencyMs: Date.now() - started,
      content: "",
      toolCalls: [],
      error: resolved.reason,
    };
  }

  const config = resolved.config;
  const doFetch = options.fetchImpl ?? fetch;

  try {
    if (config.runtime === "ollama") {
      const response = await doFetch(`${config.baseUrl}/api/chat`, {
        method: "POST",
        headers: buildHeaders(config),
        body: JSON.stringify({
          model: config.model,
          messages: options.messages,
          ...(options.tools && options.tools.length > 0 ? { tools: options.tools } : {}),
          stream: false,
          options: {
            temperature: config.temperature,
            num_predict: config.maxTokens,
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs),
      });

      if (!response.ok) {
        return {
          ok: false,
          model: config.model,
          runtime: config.runtime,
          latencyMs: Date.now() - started,
          content: "",
          toolCalls: [],
          error: `Ollama HTTP ${response.status}`,
        };
      }

      const payload = (await response.json().catch(() => null)) as {
        model?: string;
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
        };
      } | null;

      const content = payload?.message?.content?.trim() ?? "";
      const nativeCalls: ProposedToolCall[] = [];
      for (const tc of payload?.message?.tool_calls ?? []) {
        const name = tc?.function?.name?.trim();
        if (name && /^[a-z0-9_]{2,64}$/i.test(name)) {
          nativeCalls.push({
            name,
            arguments: safeParseJsonObject(tc.function?.arguments),
          });
        }
      }

      const parsedFallback = nativeCalls.length === 0 ? parseStructuredPlanJson(content) : { toolCalls: [] };
      return {
        ok: true,
        model: payload?.model || config.model,
        runtime: config.runtime,
        latencyMs: Date.now() - started,
        content: parsedFallback.answer ?? content,
        toolCalls: nativeCalls.length > 0 ? nativeCalls : parsedFallback.toolCalls,
      };
    }

    // llama.cpp server / OpenAI-compatible local runtime
    const rootBase = config.baseUrl.replace(/\/v1\/?$/, "");
    const response = await doFetch(`${rootBase}/v1/chat/completions`, {
      method: "POST",
      headers: buildHeaders(config),
      body: JSON.stringify({
        model: config.model,
        messages: options.messages,
        ...(options.tools && options.tools.length > 0 ? { tools: options.tools, tool_choice: "auto" } : {}),
        max_tokens: config.maxTokens,
        temperature: config.temperature,
        stream: false,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(config.timeoutMs),
    });

    if (!response.ok) {
      return {
        ok: false,
        model: config.model,
        runtime: config.runtime,
        latencyMs: Date.now() - started,
        content: "",
        toolCalls: [],
        error: `Local LLM HTTP ${response.status}`,
      };
    }

    const payload = (await response.json().catch(() => null)) as {
      model?: string;
      choices?: Array<{
        message?: {
          content?: string;
          tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>;
        };
      }>;
    } | null;

    const msg = payload?.choices?.[0]?.message;
    const content = msg?.content?.trim() ?? "";
    const nativeCalls: ProposedToolCall[] = [];
    for (const tc of msg?.tool_calls ?? []) {
      const name = tc?.function?.name?.trim();
      if (name && /^[a-z0-9_]{2,64}$/i.test(name)) {
        nativeCalls.push({
          name,
          arguments: safeParseJsonObject(tc.function?.arguments),
        });
      }
    }

    const parsedFallback = nativeCalls.length === 0 ? parseStructuredPlanJson(content) : { toolCalls: [] };
    return {
      ok: true,
      model: payload?.model || config.model,
      runtime: config.runtime,
      latencyMs: Date.now() - started,
      content: parsedFallback.answer ?? content,
      toolCalls: nativeCalls.length > 0 ? nativeCalls : parsedFallback.toolCalls,
    };
  } catch {
    return {
      ok: false,
      model: config.model,
      runtime: config.runtime,
      latencyMs: Date.now() - started,
      content: "",
      toolCalls: [],
      error: "تعذّر الاتصال بخادم النموذج المحلي.",
    };
  }
}

/**
 * محادثة توليدية حرة (General Conversational AI) مع النموذج المحلي الخاص دون إجبار استدعاء أدوات.
 * يحترم نفس قواعد العزل الشبكي (loopback / *.railway.internal / LAN المثبّت فقط) وبلا Telemetry.
 */
export async function callLocalLlmConversation(params: {
  messages: LocalLlmMessage[];
  modelOverride?: string | null;
  temperature?: number;
  maxTokens?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  model: string;
  runtime: string;
  latencyMs: number;
  content: string;
  error?: string;
}> {
  const started = Date.now();
  const resolved = resolveLocalLlmConfig(params.env);
  if (!resolved.ok || !resolved.config) {
    return {
      ok: false,
      model: params.modelOverride || "none",
      runtime: "disabled",
      latencyMs: Date.now() - started,
      content: "",
      error: resolved.reason,
    };
  }
  const config = resolved.config;
  const doFetch = params.fetchImpl ?? fetch;
  const targetModel =
    params.modelOverride && params.modelOverride !== "embedded-only"
      ? params.modelOverride
      : config.model;
  const temperature = params.temperature ?? 0.35;
  const maxTokens = Math.min(2048, Math.max(128, params.maxTokens ?? config.maxTokens));

  try {
    if (config.runtime === "ollama") {
      const rootBase = config.baseUrl.replace(/\/v1\/?$/, "");
      const res = await doFetch(`${rootBase}/api/chat`, {
        method: "POST",
        headers: buildHeaders(config),
        body: JSON.stringify({
          model: targetModel,
          messages: params.messages,
          stream: false,
          options: { temperature, num_predict: maxTokens },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      if (!res.ok) {
        return {
          ok: false,
          model: targetModel,
          runtime: config.runtime,
          latencyMs: Date.now() - started,
          content: "",
          error: `HTTP ${res.status}`,
        };
      }
      const data = (await res.json().catch(() => null)) as {
        model?: string;
        message?: { content?: string };
      } | null;
      const content = data?.message?.content?.trim() ?? "";
      return {
        ok: content.length > 0,
        model: data?.model || targetModel,
        runtime: config.runtime,
        latencyMs: Date.now() - started,
        content,
        ...(content ? {} : { error: "رد فارغ من النموذج المحلي." }),
      };
    }

    const rootBase = config.baseUrl.replace(/\/v1\/?$/, "");
    const res = await doFetch(`${rootBase}/v1/chat/completions`, {
      method: "POST",
      headers: buildHeaders(config),
      body: JSON.stringify({
        model: targetModel,
        messages: params.messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!res.ok) {
      return {
        ok: false,
        model: targetModel,
        runtime: config.runtime,
        latencyMs: Date.now() - started,
        content: "",
        error: `HTTP ${res.status}`,
      };
    }
    const payload = (await res.json().catch(() => null)) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    } | null;
    const content = payload?.choices?.[0]?.message?.content?.trim() ?? "";
    return {
      ok: content.length > 0,
      model: payload?.model || targetModel,
      runtime: config.runtime,
      latencyMs: Date.now() - started,
      content,
      ...(content ? {} : { error: "رد فارغ من النموذج المحلي." }),
    };
  } catch {
    return {
      ok: false,
      model: targetModel,
      runtime: config.runtime,
      latencyMs: Date.now() - started,
      content: "",
      error: "تعذّر الاتصال بخادم النموذج المحلي الخاص.",
    };
  }
}

/**
 * استخراج متجه التضمين الدلالي (Embedding Vector) من خادم النموذج المحلي عند تفعيله.
 */
export async function embedLocalText(
  text: string,
  options?: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch },
): Promise<number[] | null> {
  const resolved = resolveLocalLlmConfig(options?.env);
  if (!resolved.ok || !resolved.config) return null;
  const config = resolved.config;
  const doFetch = options?.fetchImpl ?? fetch;

  try {
    if (config.runtime === "ollama") {
      const res = await doFetch(`${config.baseUrl}/api/embed`, {
        method: "POST",
        headers: buildHeaders(config),
        body: JSON.stringify({ model: config.embedModel, input: text.slice(0, 2000) }),
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(8000, config.timeoutMs)),
      });
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as { embeddings?: number[][] } | null;
      return Array.isArray(data?.embeddings?.[0]) ? data.embeddings[0] : null;
    }

    const res = await doFetch(`${config.baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: buildHeaders(config),
      body: JSON.stringify({ model: config.embedModel, input: text.slice(0, 2000) }),
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(8000, config.timeoutMs)),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { data?: Array<{ embedding?: number[] }> } | null;
    return Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding : null;
  } catch {
    return null;
  }
}
