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
  topology: "loopback" | "railway-private-internal" | "clinic-lan" | "authenticated-https-tunnel";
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

function isRailwayPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  return h.endsWith(".railway.internal") && h.length > ".railway.internal".length;
}

function isRunningOnRailwayCloud(env: Record<string, string | undefined>): boolean {
  return Boolean(env.RAILWAY_PROJECT_ID || env.RAILWAY_ENVIRONMENT || env.RAILWAY_SERVICE_ID);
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
  if (isRailwayPrivateHost(host)) {
    // شبكة Railway الداخلية الخاصة (WireGuard private mesh — غير مكشوفة للإنترنت العام)
    topology = "railway-private-internal";
  } else if (isLoopbackHost(host)) {
    // في بيئة Railway السحابية يُمنع الاعتماد على localhost الخاص بالجهاز الشخصي للمالك
    if (isRunningOnRailwayCloud(env)) {
      return {
        ok: false,
        reason:
          "في بيئة Railway السحابية لا يُستخدم localhost الخاص بالجهاز الشخصي — اربط الخدمة الداخلية (*.railway.internal) أو دع المساعد يعمل تلقائياً بالمحرك المدمج.",
      };
    }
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

/** مواصفات النماذج المفتوحة الموصى بها + تقديرات استهلاك Railway الرسمية ($10/GB RAM + $20/vCPU + $0.15/GB Volume). */
export const RECOMMENDED_LOCAL_MODELS = [
  {
    id: "embedded-only",
    family: "AQLAN Embedded NLU",
    license: "Internal (Built-in)",
    sizeGb: 0.0005,
    minRamGb: 0,
    recommendedVcpu: 0,
    gpuRequired: false,
    railwayMonthlyEstimateUsd: "$0 إضافي (يعمل داخل خدمة التطبيق نفسها)",
    arabicQuality: "دقة 100% على الـ40 فئة و57 أداة داخلية في <2ms دون أي خدمة خارجية",
    toolCallingSupport: "Hybrid Super-Agent + Trained Softmax NLU + Multi-Step Planner",
    recommendedFor: "التشغيل الفوري 24/7 بأقل تكلفة وكخط احتياطي دائم عند توقف الخدمة التوليدية",
  },
  {
    id: "qwen2.5-0.5b-instruct-q4_k_m",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 0.47,
    minRamGb: 1,
    recommendedVcpu: 2,
    gpuRequired: false,
    railwayMonthlyEstimateUsd: "~$12–$18 / شهر (RAM 1GB + استخدام CPU فعلي)",
    arabicQuality: "خفيف وسريع للاستفسارات القصيرة لكنه يميل للهلوسة بدون حارس التثبيت",
    toolCallingSupport: "Native JSON/Tools (يتطلب حارس التحقق الأرضي)",
    recommendedFor: "التجربة الخفيفة على أجهزة ضعيفة أو خدمة Railway اقتصادية جدًا",
  },
  {
    id: "qwen2.5-1.5b-instruct-q4_k_m",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 1.04,
    minRamGb: 2,
    recommendedVcpu: 2,
    gpuRequired: false,
    railwayMonthlyEstimateUsd: "~$22–$30 / شهر (RAM 2GB + استخدام CPU فعلي)",
    arabicQuality: "توازن ممتاز للعربية واليمنية واستدعاء الأدوات على CPU فقط",
    toolCallingSupport: "Native Tool Calling + Structured JSON",
    recommendedFor: "أفضل خيار اقتصادي متوازن لخدمة Private AI Inference على Railway بدون GPU",
  },
  {
    id: "qwen2.5-3b-instruct-q4_k_m",
    family: "Qwen2.5",
    license: "Qwen Research / Apache-2.0",
    sizeGb: 1.93,
    minRamGb: 4,
    recommendedVcpu: 4,
    gpuRequired: false,
    railwayMonthlyEstimateUsd: "~$45–$60 / شهر (RAM 4GB + CPU) أو خادم مركز محلي",
    arabicQuality: "جيد جدًا للفصحى واليمنية وتخطيط المهام المركبة والتلخيص الإداري",
    toolCallingSupport: "Native Tool Calling + Multi-Step Planning",
    recommendedFor: "أفضل خيار متوازن بدون GPU أو على جهاز بذاكرة ≥ 8GB RAM",
  },
  {
    id: "gemma-3-4b-it-q4_k_m",
    family: "Gemma 3",
    license: "Gemma License",
    sizeGb: 2.5,
    minRamGb: 6,
    recommendedVcpu: 4,
    gpuRequired: false,
    railwayMonthlyEstimateUsd: "~$62–$78 / شهر (RAM 6GB) أو خادم مركز محلي",
    arabicQuality: "متقدم جدًا في المحادثة الطبيعية العربية والكتابة والتحليل الطبي العام (سياق 128K)",
    toolCallingSupport: "Structured JSON + Strong General Reasoning",
    recommendedFor: "المحادثة الطبيعية والكتابة الطبية والمحاضرات على خادم متوسط",
  },
  {
    id: "qwen2.5-7b-instruct-q4_k_m",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 4.7,
    minRamGb: 8,
    recommendedVcpu: 4,
    gpuRequired: true,
    railwayMonthlyEstimateUsd: "~$88–$115 / شهر (على CPU) — يُنصح بسيرفر خاص ببطاقة GPU 8GB+ VRAM",
    arabicQuality: "ممتاز للفصحى واليمنية والاستدلال الطبي واستدعاء الأدوات والمهام المركبة",
    toolCallingSupport: "Native Tool Calling (دقة عالية) + Structured JSON + 128K Context",
    recommendedFor: "النموذج الأساسي الموصى به لسيرفر المركز الخاص (RTX 3060/4060 8-12GB VRAM)",
  },
  {
    id: "qwen3-8b-q4_k_m",
    family: "Qwen3",
    license: "Apache-2.0",
    sizeGb: 5.0,
    minRamGb: 10,
    recommendedVcpu: 6,
    gpuRequired: true,
    railwayMonthlyEstimateUsd: "خادم خاص بالمركز (GPU ≥ 10–12GB VRAM) أو استضافة GPU خاصة",
    arabicQuality: "قوي جدًا في التفكير المنطقي والمحادثة الطبيعية والعربية والبرمجة واستدعاء الأدوات",
    toolCallingSupport: "Native Tool Calling + Hybrid Thinking Mode + Long Context",
    recommendedFor: "الترقية الذكية على سيرفر المركز ببطاقة RTX 3060 12GB / RTX 4070",
  },
  {
    id: "llama-3.1-8b-instruct-q4_k_m",
    family: "Llama 3.1",
    license: "Llama 3.1 Community",
    sizeGb: 4.9,
    minRamGb: 10,
    recommendedVcpu: 6,
    gpuRequired: true,
    railwayMonthlyEstimateUsd: "خادم خاص بالمركز (GPU ≥ 10–12GB VRAM)",
    arabicQuality: "ممتاز بالإنجليزية والطبية، وجيد بالعربية (أقل قليلًا من Qwen باللهجة اليمنية)",
    toolCallingSupport: "Native Tool Calling + 128K Context",
    recommendedFor: "الأبحاث الطبية الإنجليزية والتقارير العلمية الدولية",
  },
  {
    id: "qwen2.5-14b-instruct-q4_k_m",
    family: "Qwen2.5",
    license: "Apache-2.0",
    sizeGb: 9.0,
    minRamGb: 16,
    recommendedVcpu: 8,
    gpuRequired: true,
    railwayMonthlyEstimateUsd: "سيرفر خاص بالمركز ببطاقة GPU 16GB–24GB VRAM (مثل RTX 4060 Ti 16GB / RTX 3090)",
    arabicQuality: "أعلى مستوى ذكاء عملي مفتوح المصدر للعربية واليمنية والطب والمحادثة الحرة والتخطيط",
    toolCallingSupport: "Enterprise-grade Native Tool Calling + Complex Reasoning + 128K Context",
    recommendedFor: "أفضل خيار احترافي نهائي لسيرفر المركز الخاص (جودة قريبة من النماذج السحابية بخصوصية 100%)",
  },
] as const;
