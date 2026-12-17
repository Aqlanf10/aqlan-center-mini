/**
 * إعدادات تشغيل النموذج اللغوي المحلي المربوط ببيئة المشغّل فقط (Local LLM Runtime Config)
 *
 * مبادئ الأمان والعزل المعماري:
 * 1. الفصل الكامل بين تشغيل التطبيق على Railway وتشغيل النموذج اللغوي على جهاز المركز.
 * 2. مسار الاتصال المحلي محصور بمتغيرات بيئة المشغّل (env-pinned) ومقفول افتراضيًا (fail-closed):
 *    لا يغيّر قواعد SSRF في `lib/safe-outbound-url.ts` لمزودي لوحة الإعدادات العامة.
 * 3. يحظر دائمًا عناوين Metadata السحابية (169.254.0.0/16، fe80::/10) ومنافذ قواعد البيانات
 *    والإعادة التوجيه (redirect: "error") وبيانات الاعتماد المضمّنة في الرابط (userinfo).
 * 4. عند الاتصال عن بُعد من Railway إلى جهاز المركز عبر نفق HTTPS خاص (مثل Cloudflare Tunnel
 *    أو Reverse Proxy بـ TLS)، يُشترط HTTPS + نطاق مُصرَّح في AI_PROVIDER_ALLOWED_HOSTS +
 *    مفتاح Bearer مشفّر/معزول في LOCAL_LLM_API_KEY — ولا يُعرَّض Ollama للإنترنت العام أبدًا.
 */

import { isIP } from "node:net";

export type LocalLlmRuntimeKind = "ollama" | "llamacpp" | "openai-compatible";

export interface LocalLlmConfig {
  enabled: boolean;
  runtime: LocalLlmRuntimeKind;
  baseUrl: string;
  model: string;
  embedModel: string;
  apiKey: string | null;
  timeoutMs: number;
  maxTokens: number;
  temperature: number;
  topology: "loopback" | "clinic-lan" | "authenticated-https-tunnel";
}

export interface LocalLlmConfigValidation {
  ok: boolean;
  config?: LocalLlmConfig;
  reason?: string;
}

const FORBIDDEN_PORTS = new Set([22, 23, 25, 110, 143, 445, 3306, 5432, 6379, 27017]);
const METADATA_HOSTS = new Set(["metadata", "metadata.google.internal", "instance-data"]);

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

function isRfc1918Ipv4(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false;
  const [a, b] = hostname.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function isLinkLocalOrMetadata(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (METADATA_HOSTS.has(h)) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split(".").map(Number);
    if (a === 0 || (a === 169 && b === 254) || a >= 224) return true;
  }
  if (isIP(h) === 6) {
    if (h === "::" || /^fe[89ab]/.test(h) || h.startsWith("ff")) return true;
  }
  return false;
}

function parseCsvSet(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * يقرأ ويتحقق من إعدادات النموذج المحلي من متغيرات البيئة (fail-closed).
 */
export function resolveLocalLlmConfig(env: Record<string, string | undefined> = process.env): LocalLlmConfigValidation {
  if (env.LOCAL_LLM_ENABLED !== "true") {
    return {
      ok: false,
      reason: "النموذج اللغوي المحلي غير مفعّل (LOCAL_LLM_ENABLED !== 'true') — يعمل المحرك الهجين المحلي الاحتياطي.",
    };
  }

  const rawRuntime = (env.LOCAL_LLM_RUNTIME || "ollama").trim().toLowerCase();
  const runtime: LocalLlmRuntimeKind =
    rawRuntime === "llamacpp" || rawRuntime === "llama.cpp" || rawRuntime === "llama_cpp"
      ? "llamacpp"
      : rawRuntime === "openai-compatible" || rawRuntime === "openai_compatible"
        ? "openai-compatible"
        : "ollama";

  const rawUrl = (env.LOCAL_LLM_BASE_URL || "http://127.0.0.1:11434").trim();
  const model = (env.LOCAL_LLM_MODEL || "qwen2.5:3b-instruct").trim();
  const embedModel = (env.LOCAL_LLM_EMBED_MODEL || "nomic-embed-text").trim();
  const apiKey = env.LOCAL_LLM_API_KEY?.trim() || null;
  const timeoutMs = Math.min(120_000, Math.max(2_000, Number(env.LOCAL_LLM_TIMEOUT_MS || 25_000)));
  const maxTokens = Math.min(4096, Math.max(128, Number(env.LOCAL_LLM_MAX_TOKENS || 1024)));
  const temperature = Math.min(1, Math.max(0, Number(env.LOCAL_LLM_TEMPERATURE ?? 0.15)));

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "عنوان النموذج المحلي (LOCAL_LLM_BASE_URL) غير صالح." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "بروتوكول النموذج المحلي يجب أن يكون http أو https فقط." };
  }
  if (parsed.username || parsed.password || parsed.hash) {
    return { ok: false, reason: "يُمنع تضمين بيانات اعتماد أو أجزاء في رابط النموذج المحلي." };
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || FORBIDDEN_PORTS.has(port)) {
    return { ok: false, reason: "منفذ النموذج المحلي مرفوض أمنيًا." };
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (isLinkLocalOrMetadata(host)) {
    return { ok: false, reason: "العنوان محظور أمنيًا (metadata/link-local)." };
  }

  let topology: LocalLlmConfig["topology"];
  if (isLoopbackHost(host)) {
    topology = "loopback";
  } else if (isRfc1918Ipv4(host)) {
    const pinnedOrigins = parseCsvSet(env.LOCAL_LLM_ALLOWED_ORIGINS);
    if (!pinnedOrigins.has(parsed.origin.toLowerCase())) {
      return {
        ok: false,
        reason: "عنوان الشبكة المحلية يتطلب تثبيت الأصل الدقيق في LOCAL_LLM_ALLOWED_ORIGINS.",
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        reason: "الاتصال بنموذج على الشبكة المحلية يتطلب رمز مصادقة (LOCAL_LLM_API_KEY).",
      };
    }
    topology = "clinic-lan";
  } else {
    // اتصال عبر نفق HTTPS مشفّر من Railway إلى جهاز المركز
    if (parsed.protocol !== "https:") {
      return {
        ok: false,
        reason: "الاتصال بالنموذج عبر مضيف غير محلي يتطلب HTTPS حصراً (مثل نفق مشفّر).",
      };
    }
    const allowedHosts = parseCsvSet(env.AI_PROVIDER_ALLOWED_HOSTS);
    const pinnedOrigins = parseCsvSet(env.LOCAL_LLM_ALLOWED_ORIGINS);
    if (!allowedHosts.has(host) && !pinnedOrigins.has(parsed.origin.toLowerCase())) {
      return {
        ok: false,
        reason: "مضيف النفق غير مدرج في AI_PROVIDER_ALLOWED_HOSTS أو LOCAL_LLM_ALLOWED_ORIGINS.",
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        reason: "النفق الآمن إلى نموذج المركز يتطلب مفتاح مصادقة Bearer في LOCAL_LLM_API_KEY.",
      };
    }
    topology = "authenticated-https-tunnel";
  }

  return {
    ok: true,
    config: {
      enabled: true,
      runtime,
      baseUrl: parsed.origin + parsed.pathname.replace(/\/+$/, ""),
      model,
      embedModel,
      apiKey,
      timeoutMs,
      maxTokens,
      temperature,
      topology,
    },
  };
}

/** مواصفات النماذج المفتوحة الموصى بها حسب عتاد جهاز المركز (بدون اختراع أو مبالغة). */
export const RECOMMENDED_LOCAL_MODELS = [
  {
    id: "qwen2.5:1.5b-instruct-q4_K_M",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 1.0,
    minRamGb: 4,
    gpuRequired: false,
    arabicQuality: "جيد جدًا للأوامر المختصرة واستدعاء الأدوات",
    toolCallingSupport: "Native JSON/Tools (Hermes/Qwen format)",
    recommendedFor: "الأجهزة المحدودة (CPU فقط، مثل i7 ثنائي النواة و4–8 GB ذاكرة متاحة)",
  },
  {
    id: "qwen2.5:3b-instruct-q4_K_M",
    family: "Qwen2.5",
    license: "Qwen Research / Apache-2.0 (3B)",
    sizeGb: 1.9,
    minRamGb: 6,
    gpuRequired: false,
    arabicQuality: "ممتاز للفصحى واليمنية وتخطيط المهام المركبة",
    toolCallingSupport: "Native Tool Calling + Structured Output",
    recommendedFor: "الخيار الافتراضي المتوازن لجهاز المركز (CPU رباعي/ثماني أو GPU 4 GB)",
  },
  {
    id: "qwen2.5:7b-instruct-q4_K_M",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 4.7,
    minRamGb: 10,
    gpuRequired: true,
    arabicQuality: "فائق للفهم السريري/الإداري والمهام المركبة الطويلة",
    toolCallingSupport: "Native Tool Calling (دقة عالية جدًا)",
    recommendedFor: "محطة عمل المركز ببطاقة NVIDIA 6–8 GB VRAM أو RAM ≥ 16 GB",
  },
  {
    id: "gemma3:4b-it-qat",
    family: "Gemma 3",
    license: "Gemma Terms of Use",
    sizeGb: 3.1,
    minRamGb: 8,
    gpuRequired: false,
    arabicQuality: "ممتاز بالعربية، يدعم سياقًا طويلًا 128K",
    toolCallingSupport: "Structured JSON Tool Calling عبر قالب النظام",
    recommendedFor: "بديل عالي الجودة للعربية والتلخيص الإداري",
  },
  {
    id: "llama3.2:3b-instruct-q4_K_M",
    family: "Llama 3.2",
    license: "Llama 3.2 Community License",
    sizeGb: 2.0,
    minRamGb: 6,
    gpuRequired: false,
    arabicQuality: "جيد للعربية المختلطة بالإنجليزية والمصطلحات الطبية",
    toolCallingSupport: "Native Tool Calling",
    recommendedFor: "الأوامر المختلطة عربي/إنجليزي وسرعة الاستجابة",
  },
] as const;
