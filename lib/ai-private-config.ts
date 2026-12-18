/**
 * إعدادات AQLAN PRIVATE AI المُنفَّذة فعليًا على مستوى الخادم
 *
 * القرار المعماري للمالك:
 * - الوضع الافتراضي: PRIVATE MODE — استدلال وذاكرة وتعلم واسترجاع محلي/خاص بالمركز فقط.
 * - EXTERNAL_AI_ENABLED=false افتراضيًا، وعند تعطيله تُمنع جميع الاتصالات الخارجية حتى لو وُجدت مفاتيح API.
 * - EXTERNAL_PATIENT_DATA_SHARING=false مقفل دائمًا على الخادم: لا تخرج بيانات المرضى أو السجل المحلي أبدًا.
 * - REQUIRE_CONFIRMATION_FOR_WRITES=true مقفل دائمًا: لا كتابة/حفظ/تعديل إلا بتأكيد صريح من داخل البرنامج.
 */

import { getPool, getSettingsSafe } from "./db";
import { RECOMMENDED_LOCAL_MODELS } from "./local-llm/config";

export const PRIVATE_AI_CONFIG_KEY = "ai.private_ai.config.v1";
export const OWNER_AI_PROFILE_KEY = "ai.owner_profile.v1";

export type AiAnswerSourceOrigin =
  | "private_local_llm"
  | "clinic_tools_local"
  | "embedded_fallback"
  | "external_provider_isolated";

export interface PrivateAiConfig {
  /** 1. تشغيل وإيقاف المساعد بالكامل على مستوى الخادم (يمنع الاستدلال واستدعاء الأدوات) */
  aiAssistantEnabled: boolean;
  /** 2. تشغيل وإيقاف النموذج التوليدي الخاص بالمركز */
  privateAiEnabled: boolean;
  /** 3. السماح باستخدام المزودات الخارجية أو تعطيلها بالكامل حتى مع وجود مفاتيح API */
  externalAiEnabled: boolean;
  /** 4. السماح بالتراجع لمزود خارجي (للأسئلة العامة فقط وبعد التعقيم وبلا بيانات مرضى) */
  externalAiFallback: boolean;
  /** مقفل دائمًا على false: يُمنع مشاركة بيانات المرضى مع أي مزود خارجي */
  readonly externalPatientDataSharing: false;
  /** 5. تشغيل وإيقاف الذاكرة المحلية المعزولة */
  localMemoryEnabled: boolean;
  /** 6. تشغيل وإيقاف التعلم الخاضع للمراجعة من التصحيحات المعتمدة */
  supervisedLearningEnabled: boolean;
  /** 7. السماح للمساعد باستدعاء أدوات ووظائف البرنامج ضمن الصلاحيات */
  aiActionsEnabled: boolean;
  /** 8. خيار مستقبلي للمساعد الصوتي العربي المحلي (STT/TTS محلي بدون سحابة) */
  voiceAssistantEnabled: boolean;
  /** مقفل دائمًا على true: جميع الكتابات تحتاج تأكيدًا صريحًا موقّعًا */
  readonly requireConfirmationForWrites: true;
  /** 9. النموذج المحلي النشط (قابل للتبديل دون إعادة بناء البرنامج) */
  activeLocalModel: string;
  /** 10. المزود الخارجي المختار والنموذج عند تفعيل المزودات الخارجية مستقبلًا */
  activeExternalProviderId: string | null;
  activeExternalModel: string | null;
  /** هل الإعداد محفوظ صراحةً في قاعدة البيانات أم ما زال على الافتراضي؟ */
  explicitlyConfigured: boolean;
}

export interface OwnerLongTermProfile {
  communicationStyle: string;
  managementPreferences: string[];
  standingInstructions: string[];
  updatedAt: string;
  updatedBy?: string;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === "true" || raw === "1" || raw === "yes") return true;
  if (raw === "false" || raw === "0" || raw === "no") return false;
  return fallback;
}

export function getDefaultPrivateAiConfig(): PrivateAiConfig {
  return {
    aiAssistantEnabled: envBool("AI_ASSISTANT_ENABLED", true),
    privateAiEnabled: envBool("PRIVATE_AI_ENABLED", true),
    externalAiEnabled: envBool("EXTERNAL_AI_ENABLED", false),
    externalAiFallback: envBool("EXTERNAL_AI_FALLBACK", false),
    externalPatientDataSharing: false,
    localMemoryEnabled: envBool("LOCAL_MEMORY_ENABLED", true),
    supervisedLearningEnabled: envBool("SUPERVISED_LEARNING_ENABLED", true),
    aiActionsEnabled: envBool("AI_ACTIONS_ENABLED", true),
    voiceAssistantEnabled: envBool("VOICE_ASSISTANT_ENABLED", false),
    requireConfirmationForWrites: true,
    activeLocalModel: process.env.LOCAL_LLM_MODEL?.trim() || "qwen2.5-7b-instruct-q4_k_m",
    activeExternalProviderId: null,
    activeExternalModel: null,
    explicitlyConfigured: false,
  };
}

const ALLOWED_LOCAL_MODEL_IDS = new Set<string>(RECOMMENDED_LOCAL_MODELS.map((m) => m.id));

/**
 * تحليل إعدادات AQLAN PRIVATE AI من قاموس `settings` الموثوق على الخادم.
 * يحترم الوضع الافتراضي PRIVATE MODE (`externalAiEnabled=false`) دائمًا.
 */
export function resolvePrivateAiConfigFromMap(
  settingsMap: Record<string, string> | null | undefined,
): PrivateAiConfig {
  const defaults = getDefaultPrivateAiConfig();
  const raw = settingsMap?.[PRIVATE_AI_CONFIG_KEY];
  const legacyModel = settingsMap?.["ai.server_agent.model_profile"]?.trim();

  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PrivateAiConfig>;
      const activeLocalModel =
        typeof parsed.activeLocalModel === "string" && parsed.activeLocalModel.trim()
          ? parsed.activeLocalModel.trim()
          : legacyModel || defaults.activeLocalModel;

      return {
        aiAssistantEnabled:
          typeof parsed.aiAssistantEnabled === "boolean" ? parsed.aiAssistantEnabled : defaults.aiAssistantEnabled,
        privateAiEnabled:
          typeof parsed.privateAiEnabled === "boolean" ? parsed.privateAiEnabled : defaults.privateAiEnabled,
        externalAiEnabled:
          typeof parsed.externalAiEnabled === "boolean" ? parsed.externalAiEnabled : defaults.externalAiEnabled,
        externalAiFallback:
          typeof parsed.externalAiFallback === "boolean" ? parsed.externalAiFallback : defaults.externalAiFallback,
        externalPatientDataSharing: false, // مقفل دائمًا على مستوى الخادم
        localMemoryEnabled:
          typeof parsed.localMemoryEnabled === "boolean" ? parsed.localMemoryEnabled : defaults.localMemoryEnabled,
        supervisedLearningEnabled:
          typeof parsed.supervisedLearningEnabled === "boolean"
            ? parsed.supervisedLearningEnabled
            : defaults.supervisedLearningEnabled,
        aiActionsEnabled:
          typeof parsed.aiActionsEnabled === "boolean" ? parsed.aiActionsEnabled : defaults.aiActionsEnabled,
        voiceAssistantEnabled:
          typeof parsed.voiceAssistantEnabled === "boolean"
            ? parsed.voiceAssistantEnabled
            : defaults.voiceAssistantEnabled,
        requireConfirmationForWrites: true, // مقفل دائمًا على مستوى الخادم
        activeLocalModel,
        activeExternalProviderId:
          typeof parsed.activeExternalProviderId === "string" && parsed.activeExternalProviderId.trim()
            ? parsed.activeExternalProviderId.trim()
            : null,
        activeExternalModel:
          typeof parsed.activeExternalModel === "string" && parsed.activeExternalModel.trim()
            ? parsed.activeExternalModel.trim()
            : null,
        explicitlyConfigured: true,
      };
    } catch {
      // fallback to defaults below
    }
  }

  // توافق رجعي حصري مع تفعيل ai.clinical_external القديم الصريح (يظل false افتراضيًا في جميع العيادات)
  const explicitLegacyExternal =
    process.env.EXTERNAL_AI_ENABLED === undefined && settingsMap?.["ai.clinical_external"] === "true";

  return {
    ...defaults,
    externalAiEnabled: explicitLegacyExternal ? true : defaults.externalAiEnabled,
    externalAiFallback: explicitLegacyExternal ? true : defaults.externalAiFallback,
    activeLocalModel: legacyModel || defaults.activeLocalModel,
    explicitlyConfigured: false,
  };
}

export async function loadPrivateAiConfig(isDbConnected = true): Promise<PrivateAiConfig> {
  const map: Record<string, string> = {};
  if (isDbConnected) {
    try {
      const { rows } = await getPool().query<{ key: string; value: string }>(
        `SELECT key, value FROM settings WHERE key = ANY($1::text[])`,
        [[PRIVATE_AI_CONFIG_KEY, "ai.server_agent.model_profile", "ai.clinical_external"]],
      );
      for (const r of rows) {
        if (r.key && typeof r.value === "string") map[r.key] = r.value;
      }
    } catch {
      // في بيئة اختبارات الوحدة بدون قاعدة بيانات حية، نعتمد getSettingsSafe المحقونة
    }
  }
  if (!map[PRIVATE_AI_CONFIG_KEY] && !map["ai.clinical_external"]) {
    const safe = await getSettingsSafe().catch(() => null);
    if (safe) {
      for (const [k, v] of Object.entries(safe)) {
        if (typeof v === "string" && !(k in map)) map[k] = v;
      }
    }
  }
  return resolvePrivateAiConfigFromMap(map);
}

export async function savePrivateAiConfig(
  patch: Partial<Omit<PrivateAiConfig, "externalPatientDataSharing" | "requireConfirmationForWrites" | "explicitlyConfigured">>,
  updatedBy: string,
): Promise<PrivateAiConfig> {
  const current = await loadPrivateAiConfig();
  const nextModel =
    typeof patch.activeLocalModel === "string" && patch.activeLocalModel.trim()
      ? patch.activeLocalModel.trim()
      : current.activeLocalModel;

  if (patch.activeLocalModel && !ALLOWED_LOCAL_MODEL_IDS.has(nextModel) && !/^[a-z0-9._:/-]{3,80}$/i.test(nextModel)) {
    throw new Error("اسم النموذج المحلي غير صالح.");
  }

  const next: PrivateAiConfig = {
    aiAssistantEnabled:
      typeof patch.aiAssistantEnabled === "boolean" ? patch.aiAssistantEnabled : current.aiAssistantEnabled,
    privateAiEnabled:
      typeof patch.privateAiEnabled === "boolean" ? patch.privateAiEnabled : current.privateAiEnabled,
    externalAiEnabled:
      typeof patch.externalAiEnabled === "boolean" ? patch.externalAiEnabled : current.externalAiEnabled,
    externalAiFallback:
      typeof patch.externalAiFallback === "boolean" ? patch.externalAiFallback : current.externalAiFallback,
    externalPatientDataSharing: false,
    localMemoryEnabled:
      typeof patch.localMemoryEnabled === "boolean" ? patch.localMemoryEnabled : current.localMemoryEnabled,
    supervisedLearningEnabled:
      typeof patch.supervisedLearningEnabled === "boolean"
        ? patch.supervisedLearningEnabled
        : current.supervisedLearningEnabled,
    aiActionsEnabled:
      typeof patch.aiActionsEnabled === "boolean" ? patch.aiActionsEnabled : current.aiActionsEnabled,
    voiceAssistantEnabled:
      typeof patch.voiceAssistantEnabled === "boolean"
        ? patch.voiceAssistantEnabled
        : current.voiceAssistantEnabled,
    requireConfirmationForWrites: true,
    activeLocalModel: nextModel,
    activeExternalProviderId:
      patch.activeExternalProviderId === null
        ? null
        : typeof patch.activeExternalProviderId === "string"
          ? patch.activeExternalProviderId.trim() || null
          : current.activeExternalProviderId,
    activeExternalModel:
      patch.activeExternalModel === null
        ? null
        : typeof patch.activeExternalModel === "string"
          ? patch.activeExternalModel.trim() || null
          : current.activeExternalModel,
    explicitlyConfigured: true,
  };

  // إذا أُوقف المزود الخارجي، يُوقف التراجع الخارجي تلقائيًا كذلك لمنع أي التباس
  if (!next.externalAiEnabled) {
    next.externalAiFallback = false;
  }

  const pool = getPool();
  await pool.query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [PRIVATE_AI_CONFIG_KEY, JSON.stringify(next)],
  );

  // مزامنة ai.server_agent.model_profile و ai_settings.enabled حتى لا يوجد أي تضارب
  await pool.query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('ai.server_agent.model_profile', $1, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [next.activeLocalModel],
  );

  if (typeof patch.aiAssistantEnabled === "boolean") {
    await pool.query(
      `INSERT INTO ai_settings (id, enabled, provider, base_url, model, updated_by, updated_at)
       VALUES (1, $1, 'custom', '', $2, $3, NOW())
       ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [next.aiAssistantEnabled, next.activeLocalModel, updatedBy],
    );
  }

  return next;
}

export async function loadOwnerLongTermProfile(): Promise<OwnerLongTermProfile> {
  const fallback: OwnerLongTermProfile = {
    communicationStyle: "مهني، مباشر، منظم بنقاط وجداول واضحة باللغة العربية، مع التمييز الصريح بين الحقائق والتوصيات.",
    managementPreferences: [
      "عرض الأرصدة المالية مفصّلة حسب كل عملة دون خلط (YER / SAR / USD).",
      "إبقاء القرار الطبي النهائي واعتماد الخطط والقياسات السريرية بيد الطبيب.",
      "عدم الحفظ أو التعديل أو الإرسال إلا بعد تأكيد صريح من داخل البرنامج.",
    ],
    standingInstructions: [],
    updatedAt: new Date(0).toISOString(),
  };

  let raw: string | undefined;
  try {
    const { rows } = await getPool().query<{ value: string }>(
      `SELECT value FROM settings WHERE key = $1`,
      [OWNER_AI_PROFILE_KEY],
    );
    raw = rows[0]?.value;
  } catch {
    raw = undefined;
  }
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<OwnerLongTermProfile>;
    return {
      communicationStyle:
        typeof parsed.communicationStyle === "string" && parsed.communicationStyle.trim()
          ? parsed.communicationStyle.trim().slice(0, 600)
          : fallback.communicationStyle,
      managementPreferences: Array.isArray(parsed.managementPreferences)
        ? parsed.managementPreferences.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : fallback.managementPreferences,
      standingInstructions: Array.isArray(parsed.standingInstructions)
        ? parsed.standingInstructions.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
        : [],
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : undefined,
    };
  } catch {
    return fallback;
  }
}

export async function saveOwnerLongTermProfile(
  profile: Omit<OwnerLongTermProfile, "updatedAt" | "updatedBy">,
  updatedBy: string,
): Promise<OwnerLongTermProfile> {
  const clean: OwnerLongTermProfile = {
    communicationStyle: String(profile.communicationStyle || "").trim().slice(0, 600),
    managementPreferences: (profile.managementPreferences || [])
      .map((s) => String(s).trim().slice(0, 240))
      .filter(Boolean)
      .slice(0, 20),
    standingInstructions: (profile.standingInstructions || [])
      .map((s) => String(s).trim().slice(0, 240))
      .filter(Boolean)
      .slice(0, 20),
    updatedAt: new Date().toISOString(),
    updatedBy,
  };
  await getPool().query(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [OWNER_AI_PROFILE_KEY, JSON.stringify(clean)],
  );
  return clean;
}
