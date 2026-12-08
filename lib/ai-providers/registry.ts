/**
 * سجل مزودي الذكاء الاصطناعي المركزي (Dynamic AI Provider Registry)
 *
 * يتولى:
 * 1. إدارة المزودين وحفظهم مشفرين في قاعدة البيانات
 * 2. السلسلة الاحتياطية الذكية (Fallback Chain Execution)
 * 3. حماية وتشفير المفاتيح وعدم كشفها للواجهة
 * 4. ربط المحولات (Adapters)
 */

import { getPool, recordAudit } from "../db";
import { withTransaction } from "../transactions";
import { encryptSecret, maskKey, decryptSecret } from "../secretbox";
import { sanitizeCustomHeaders, validateOutboundUrl } from "../safe-outbound-url";
import type {
  AiProviderConfig,
  AiProviderInput,
  AiProviderView,
  FallbackChatResult,
} from "./types";
import { getProviderAdapter, hasCustomHeaderConflict } from "./adapters";
import type { AiChatMessage, AiChatOptions, AiTestOutcome } from "../ai";

// ─── 1. استرجاع المزودين وتكوين المزود الأساسي ───────────────────────────────

export async function seedGeminiProviderIfMissing(pool: any): Promise<void> {
  const envKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!envKey || !envKey.trim()) return;

  try {
    const { rows } = await pool.query(
      `SELECT id, api_key_enc FROM ai_providers WHERE id = 'google-gemini'`,
    );
    if (rows.length === 0 || !rows[0].api_key_enc) {
      const keyEnc = encryptSecret(envKey.trim());
      await pool.query(
        `INSERT INTO ai_providers (
          id, name, protocol_type, base_url, model, models,
          organization_id, api_key_enc, timeout_ms, max_tokens, temperature,
          enabled, is_default, priority,
          last_test_at, last_test_ok, last_test_message, last_test_latency,
          updated_by, updated_at
        )
        VALUES (
          'google-gemini',
          'Google Gemini',
          'google-gemini',
          'https://generativelanguage.googleapis.com',
          'gemini-2.5-flash',
          ARRAY['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-pro', 'gemini-3.6-flash'],
          'projects/774730465825',
          $1,
          20000,
          2048,
          0.2,
          TRUE,
          NOT EXISTS (SELECT 1 FROM ai_providers WHERE is_default = TRUE),
          10,
          NULL,
          NULL,
          NULL,
          NULL,
          'admin',
          NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          api_key_enc = EXCLUDED.api_key_enc,
          last_test_at = NULL,
          last_test_ok = NULL,
          last_test_message = NULL,
          last_test_latency = NULL,
          updated_at = NOW()
        WHERE ai_providers.api_key_enc IS NULL OR ai_providers.api_key_enc = ''`,
        [keyEnc],
      );

      // A saved environment key is not a successful API response. Never demote the owner's existing default.
    }
  } catch {
    // تجاوز آمن في حال عدم ضبط SESSION_SECRET بعد
  }
}

/** (TD-06) رسالة تعذّر قراءة إعدادات المزودين — مختلفة عمدًا عن «فشل جميع المزودين». */
export const AI_PROVIDERS_UNREADABLE = "تعذّر قراءة إعدادات مزودي الذكاء الاصطناعي من قاعدة البيانات.";

/**
 * (TD-06 / TD-REG-018) خطوةٌ جانبية فشلت (بذر/توافق رجعي): لا تُسقط ما بعدها، لكنها لا
 * تُبتلع صامتة — تُسجَّل بوسمٍ ثابت فقط دون نص الخطأ الخام (بلا مفاتيح ولا بيانات).
 */
function logRegistryFailure(step: string): (error: unknown) => null {
  return (_error) => {
    // Database/transport errors may embed credentials, URLs or raw row values.
    // Keep the fixed operation marker, never the untrusted error payload.
    console.error(`[ai-providers] ${step} failed`);
    return null;
  };
}

export async function listAiProviders(): Promise<AiProviderConfig[]> {
  const pool = getPool();

  await seedGeminiProviderIfMissing(pool).catch(logRegistryFailure("seed default provider"));

  // فحص ما إذا كان الجدول يحتوي على مزودين
  const { rows } = await pool.query<any>(`
    SELECT id, name, protocol_type, base_url, api_endpoint, model, models,
           api_key_enc, organization_id, custom_headers, timeout_ms, max_tokens,
           temperature, enabled, is_default, priority, task_models,
           last_test_at, last_test_ok, last_test_message, last_test_latency,
           created_at, updated_at, updated_by
    FROM ai_providers
    ORDER BY priority ASC, id ASC
  `);

  if (rows.length === 0) {
    // محاولة الهجرة التلقائية من ai_settings إن وُجدت
    await pool.query(`
      INSERT INTO ai_providers (
        id, name, protocol_type, base_url, model, models, api_key_enc,
        enabled, is_default, priority, created_at, updated_at
      )
      SELECT
        s.provider,
        CASE
          WHEN s.provider = 'zai' THEN 'Z.ai / GLM'
          WHEN s.provider = 'openai' THEN 'OpenAI'
          ELSE 'واجهة متوافقة (OpenAI-compatible)'
        END,
        'openai-compatible',
        s.base_url,
        s.model,
        ARRAY[s.model],
        s.api_key_enc,
        s.enabled,
        TRUE,
        1,
        NOW(),
        NOW()
      FROM ai_settings s
      WHERE s.id = 1
      ON CONFLICT (id) DO NOTHING;
    `).catch(logRegistryFailure("migrate legacy ai_settings provider"));

    const reload = await pool.query<any>(`
      SELECT id, name, protocol_type, base_url, api_endpoint, model, models,
             api_key_enc, organization_id, custom_headers, timeout_ms, max_tokens,
             temperature, enabled, is_default, priority, task_models,
             last_test_at, last_test_ok, last_test_message, last_test_latency,
             created_at, updated_at, updated_by
      FROM ai_providers
      ORDER BY priority ASC, id ASC
    `);

    return reload.rows.map(mapRowToConfig);
  }

  return rows.map(mapRowToConfig);
}

export async function getAiProvider(id: string): Promise<AiProviderConfig | null> {
  const { rows } = await getPool().query<any>(
    `SELECT * FROM ai_providers WHERE id = $1`,
    [id],
  );
  if (rows.length === 0) return null;
  return mapRowToConfig(rows[0]);
}

function mapRowToConfig(row: any): AiProviderConfig {
  return {
    id: row.id,
    name: row.name,
    protocolType: row.protocol_type,
    baseUrl: row.base_url,
    apiEndpoint: row.api_endpoint ?? null,
    model: row.model,
    models: Array.isArray(row.models) ? row.models : (row.model ? [row.model] : []),
    apiKeyEnc: row.api_key_enc ?? null,
    organizationId: row.organization_id ?? null,
    customHeaders: typeof row.custom_headers === "object" ? row.custom_headers : {},
    timeoutMs: row.timeout_ms ?? 30000,
    maxTokens: row.max_tokens ?? 2048,
    temperature: Number(row.temperature ?? 0.2),
    enabled: Boolean(row.enabled),
    isDefault: Boolean(row.is_default),
    priority: Number(row.priority ?? 10),
    taskModels: typeof row.task_models === "object" ? row.task_models : {},
    lastTestAt: row.last_test_at ? new Date(row.last_test_at) : null,
    lastTestOk: row.last_test_ok !== null ? Boolean(row.last_test_ok) : null,
    lastTestMessage: row.last_test_message ?? null,
    lastTestLatency: row.last_test_latency ? Number(row.last_test_latency) : null,
    createdAt: row.created_at ? new Date(row.created_at) : undefined,
    updatedAt: row.updated_at ? new Date(row.updated_at) : undefined,
    updatedBy: row.updated_by ?? null,
  };
}

export function toAiProviderView(config: AiProviderConfig): AiProviderView {
  // Previous environment seeding fabricated this exact success message without a network call.
  const unverifiedLegacySeed = config.id === "google-gemini"
    && config.lastTestMessage === "الاتصال ناجح ومعتمد — النموذج gemini-2.5-flash";
  let keyMasked = "";
  if (config.apiKeyEnc) {
    try {
      keyMasked = maskKey(decryptSecret(config.apiKeyEnc));
    } catch {
      keyMasked = "•••••••• (محفوظ)";
    }
  }

  return {
    id: config.id,
    name: config.name,
    protocolType: config.protocolType,
    baseUrl: config.baseUrl,
    apiEndpoint: config.apiEndpoint ?? null,
    model: config.model,
    models: config.models,
    hasKey: Boolean(config.apiKeyEnc),
    keyMasked,
    organizationId: config.organizationId ?? null,
    customHeaders: config.customHeaders ?? {},
    timeoutMs: config.timeoutMs,
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    enabled: config.enabled,
    isDefault: config.isDefault,
    priority: config.priority,
    taskModels: config.taskModels ?? {},
    lastTestAt: !unverifiedLegacySeed && config.lastTestAt ? config.lastTestAt.toISOString() : null,
    lastTestOk: unverifiedLegacySeed ? null : (config.lastTestOk ?? null),
    lastTestMessage: unverifiedLegacySeed ? "لم يُثبت الاتصال بعد — أعد اختبار المزود." : (config.lastTestMessage ?? null),
    lastTestLatency: unverifiedLegacySeed ? null : (config.lastTestLatency ?? null),
    createdAt: config.createdAt ? config.createdAt.toISOString() : null,
    updatedAt: config.updatedAt ? config.updatedAt.toISOString() : null,
    updatedBy: config.updatedBy ?? null,
  };
}

// ─── 2. التحقق والحفظ ─────────────────────────────────────────────────────────

export function validateProviderInput(input: AiProviderInput): string | null {
  // JSON from an HTTP caller is not guaranteed to match the TypeScript type.
  // Reject malformed fields before calling trim or performing any persistence.
  if (!input || typeof input !== "object" || Array.isArray(input)
    || typeof input.id !== "string" || typeof input.name !== "string"
    || typeof input.baseUrl !== "string" || typeof input.model !== "string"
    || (input.apiEndpoint != null && typeof input.apiEndpoint !== "string")
    || (input.organizationId != null && typeof input.organizationId !== "string")
    || (input.apiKey !== undefined && typeof input.apiKey !== "string")) {
    return "أنواع حقول إعدادات المزود غير صالحة.";
  }
  const id = input.id?.trim();
  if (!id || !/^[a-z0-9-_]{2,50}$/i.test(id)) {
    return "معرف المزود الداخلي (ID) يجب أن يحتوي على حروف لاتينية وأرقام وشرطات فقط (2-50 حرفاً).";
  }
  const name = input.name?.trim();
  if (!name || name.length < 2 || name.length > 100) {
    return "اسم المزود يجب ألا يقل عن حرفين ولا يزيد عن 100 حرف.";
  }
  const allowedProtocols = [
    "openai-compatible",
    "openai-responses",
    "anthropic-compatible",
    "google-gemini",
    "custom-http",
  ];
  if (!input.protocolType || !allowedProtocols.includes(input.protocolType)) {
    return "نوع بروتوكول المزود غير مدعوم.";
  }
  const base = input.baseUrl?.trim();
  if (!base || !/^https?:\/\/.+/.test(base)) {
    return "عنوان Base URL يجب أن يبدأ بـ http:// أو https://.";
  }
  /* (P2/S7) التحقق عند الحفظ — لا regex وحدها بعد الآن: البنية والسياسة
     الأمنية من بوابة SSRF الموحدة (فحص متزامن بلا DNS هنا؛ الـDNS يُفحص
     عند كل اتصال فعلي في المحولات). */
  const outbound = validateOutboundUrl(base, {
    isProduction: process.env.NODE_ENV === "production",
  });
  if (!outbound.ok) {
    return outbound.reason ?? "عنوان Base URL غير مقبول أمنياً.";
  }
  /* المسار الفرعي للـAPI نسبي حصراً — لا يحمل مضيفاً مستقلاً يهرب من الفحص. */
  if (input.apiEndpoint !== undefined && input.apiEndpoint !== null
    && input.apiEndpoint.trim() !== "" && !input.apiEndpoint.trim().startsWith("/")) {
    return "مسار API الفرعي يجب أن يبدأ بشرطة مائلة ويكون مساراً نسبياً.";
  }
  /* ترويسات المزود المخصصة: المحجوبة (Host/Cookie/Transfer-Encoding/…)
     تُرفض هنا — قبل أن تصل يوماً إلى fetch. */
  const headerCheck = sanitizeCustomHeaders(input.customHeaders);
  if (!headerCheck.ok) {
    return headerCheck.reason ?? "ترويسات مخصصة غير صالحة.";
  }
  if (hasCustomHeaderConflict(headerCheck.headers, input.protocolType, input.organizationId?.trim())) {
    return "ترويسات المزود المخصصة تتعارض مع ترويسات يديرها النظام.";
  }
  const model = input.model?.trim();
  if (!model || !/^[A-Za-z0-9._:/-]{1,120}$/.test(model)) {
    return "اسم النموذج الافتراضي غير صالح (1-120 حرفاً).";
  }
  // Model collections arrive from JSON too. A scalar or object must not reach
  // the database as a model list, and task overrides must be strings.
  const validModelName = (value: unknown): value is string =>
    typeof value === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(value);
  if (input.models !== undefined &&
      (!Array.isArray(input.models) || !input.models.every(validModelName))) {
    return "قائمة نماذج المزود غير صالحة.";
  }
  if (input.taskModels != null &&
      (typeof input.taskModels !== "object" || Array.isArray(input.taskModels) ||
       Object.values(input.taskModels).some(value => typeof value !== "string" ||
         (value !== "" && !validModelName(value))))) {
    return "نماذج المهام المخصصة غير صالحة.";
  }
  if (input.apiKey !== undefined && input.apiKey.trim().length > 0 && input.apiKey.trim().length < 4) {
    return "مفتاح API قصير جداً.";
  }
  // JSON scalar values must not be coerced by comparisons or by PostgreSQL.
  // In particular, a string "false" is not a boolean and must not enable a provider.
  if ((input.enabled !== undefined && typeof input.enabled !== "boolean")
    || (input.isDefault !== undefined && typeof input.isDefault !== "boolean")
    || (input.timeoutMs !== undefined && !Number.isInteger(input.timeoutMs))
    || (input.maxTokens !== undefined && !Number.isInteger(input.maxTokens))
    || (input.temperature !== undefined && !Number.isFinite(input.temperature))
    || (input.priority !== undefined && (!Number.isInteger(input.priority)
      || input.priority < -2147483648 || input.priority > 2147483647))) {
    return "أنواع الحقول الرقمية أو المنطقية للمزود غير صالحة.";
  }
  if (input.timeoutMs !== undefined && (input.timeoutMs < 1000 || input.timeoutMs > 120000)) {
    return "مهلة الاتصال (Timeout) يجب أن تتراوح بين 1000 و 120000 مللي ثانية.";
  }
  if (input.maxTokens !== undefined && (input.maxTokens < 1 || input.maxTokens > 128000)) {
    return "أقصى عدد للرموز (Max Tokens) يجب أن يكون بين 1 و 128000.";
  }
  if (input.temperature !== undefined && (input.temperature < 0 || input.temperature > 2)) {
    return "درجة العشوائية (Temperature) يجب أن تكون بين 0 و 2.";
  }
  return null;
}

export class AiProviderCredentialConflictError extends Error {
  constructor() {
    super("يلزم إدخال مفتاحًا جديدًا عند تغيير وجهة اتصال المزود أو بروتوكوله أو مؤسسته، وإزالة الترويسات السابقة أو استبدال قيمها.");
    this.name = "AiProviderCredentialConflictError";
  }
}

export async function saveAiProvider(
  input: AiProviderInput,
  actor: string,
  actorRole?: string | null,
): Promise<AiProviderConfig> {
  const pool = getPool();
  const id = input.id.trim().toLowerCase();
  const name = input.name.trim();
  const baseUrl = input.baseUrl.trim();
  const model = input.model.trim();
  const models = input.models && input.models.length > 0 ? input.models : [model];

  let newKeyEnc: string | null = null;
  if (input.apiKey && input.apiKey.trim().length > 0) {
    newKeyEnc = encryptSecret(input.apiKey.trim());
  }

  const isDefault = input.isDefault === true;
  const result = await withTransaction(pool, async (client) => {
    // Serialize all registry saves, including two different default providers.
    // A lock on only the chosen row would not protect the default switch.
    await client.query("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
    if (isDefault) {
      // إلغاء تعيين كافتراضي عن باقي المزودين
      await client.query(`UPDATE ai_providers SET is_default = FALSE WHERE id <> $1`, [id]);
    }

    const saved = await client.query(
      `INSERT INTO ai_providers (
         id, name, protocol_type, base_url, api_endpoint, model, models,
         api_key_enc, organization_id, custom_headers, timeout_ms, max_tokens,
         temperature, enabled, is_default, priority, task_models,
         updated_by, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, clock_timestamp())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         protocol_type = EXCLUDED.protocol_type,
         base_url = EXCLUDED.base_url,
         api_endpoint = EXCLUDED.api_endpoint,
         model = EXCLUDED.model,
         models = EXCLUDED.models,
         api_key_enc = COALESCE(EXCLUDED.api_key_enc, ai_providers.api_key_enc),
         organization_id = EXCLUDED.organization_id,
         custom_headers = EXCLUDED.custom_headers,
         timeout_ms = EXCLUDED.timeout_ms,
         max_tokens = EXCLUDED.max_tokens,
         temperature = EXCLUDED.temperature,
         enabled = EXCLUDED.enabled,
         is_default = EXCLUDED.is_default,
         priority = EXCLUDED.priority,
         task_models = EXCLUDED.task_models,
         last_test_at = NULL,
         last_test_ok = NULL,
         last_test_message = NULL,
         last_test_latency = NULL,
         updated_by = EXCLUDED.updated_by,
         updated_at = clock_timestamp()
       -- A saved credential belongs to its original transport destination.
       WHERE (
         ai_providers.api_key_enc IS NULL
         OR EXCLUDED.api_key_enc IS NOT NULL
         OR (ai_providers.protocol_type IS NOT DISTINCT FROM EXCLUDED.protocol_type
             AND ai_providers.base_url IS NOT DISTINCT FROM EXCLUDED.base_url
             AND ai_providers.api_endpoint IS NOT DISTINCT FROM EXCLUDED.api_endpoint
             AND ai_providers.organization_id IS NOT DISTINCT FROM EXCLUDED.organization_id)
       )
       -- Custom headers may also hold opaque credentials. A new API key
       -- does not authorize forwarding an old header value to a new destination.
       AND (
         (ai_providers.protocol_type IS NOT DISTINCT FROM EXCLUDED.protocol_type
          AND ai_providers.base_url IS NOT DISTINCT FROM EXCLUDED.base_url
          AND ai_providers.api_endpoint IS NOT DISTINCT FROM EXCLUDED.api_endpoint
          AND ai_providers.organization_id IS NOT DISTINCT FROM EXCLUDED.organization_id)
         OR NOT EXISTS (
           SELECT 1
           FROM jsonb_each_text(COALESCE(ai_providers.custom_headers::jsonb, '{}'::jsonb)) AS previous_header
           JOIN jsonb_each_text(COALESCE(EXCLUDED.custom_headers::jsonb, '{}'::jsonb)) AS incoming_header
             ON btrim(previous_header.value) = btrim(incoming_header.value)
           WHERE btrim(previous_header.value) <> ''
         )
       )
       RETURNING *`,
      [
        id,
        name,
        input.protocolType || "openai-compatible",
        baseUrl,
        input.apiEndpoint?.trim() || null,
        model,
        models,
        newKeyEnc,
        input.organizationId?.trim() || null,
        JSON.stringify(input.customHeaders || {}),
        input.timeoutMs ?? 30000,
        input.maxTokens ?? 2048,
        input.temperature ?? 0.2,
        input.enabled !== false,
        isDefault,
        input.priority ?? 10,
        JSON.stringify(input.taskModels || {}),
        actor,
      ],
    );

    // A rejected upsert must also roll back any default-provider switch.
    if (saved.rows.length === 0) {
      throw new AiProviderCredentialConflictError();
    }

    // تحديث ai_settings القديم إن كان هذا هو المزود الافتراضي (للتوافق الرجعي الكامل)
    if (isDefault) {
      // The saved registry row owns the credential. Never carry over the
      // previous default provider's legacy credential or connection evidence.
      await client.query(
        `UPDATE ai_settings
         SET provider = $1, base_url = $2, model = $3,
             api_key_enc = $4,
             enabled = $5, updated_at = clock_timestamp(),
             last_test_at = NULL, last_test_ok = NULL, last_test_message = NULL
         WHERE id = 1`,
        [id, baseUrl, model, saved.rows[0].api_key_enc ?? null, input.enabled !== false],
      );
    }

    return saved;
  });

  await recordAudit({
    action: "ai.provider.save",
    entity: "ai_providers",
    entityId: id,
    entityLabel: name,
    details: {
      providerId: id,
      name,
      protocol: input.protocolType,
      model,
      isDefault,
      enabled: input.enabled !== false,
      keyChanged: Boolean(newKeyEnc),
    },
    actor,
    actorRole: actorRole ?? null,
  });

  return mapRowToConfig(result.rows[0]);
}

export async function deleteAiProvider(
  id: string,
  actor: string,
  actorRole?: string | null,
): Promise<{ ok: boolean; message?: string }> {
  const pool = getPool();
  const deletion = await withTransaction(pool, async (client) => {
    // Serialize the last-provider guard and default switch with save/reorder.
    await client.query("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
    const { rows } = await client.query(
      "SELECT id, name, is_default FROM ai_providers ORDER BY priority ASC, id ASC",
    );
    const existing = rows.find((row) => row.id === id);
    if (!existing) {
      return { ok: false as const, message: "المزود غير موجود." };
    }
    if (rows.length <= 1) {
      return { ok: false as const, message: "لا يمكن حذف المزود الوحيد في النظام." };
    }

    const removed = await client.query("DELETE FROM ai_providers WHERE id = $1", [id]);
    if (removed.rowCount !== 1) throw new Error("Provider deletion failed");

    if (existing.is_default) {
      const replacement = await client.query(
        `UPDATE ai_providers SET is_default = TRUE
         WHERE id = (SELECT id FROM ai_providers ORDER BY priority ASC, id ASC LIMIT 1)
         RETURNING id, base_url, model, api_key_enc, enabled`,
      );
      if (replacement.rows.length !== 1) throw new Error("Default provider replacement failed");
      const next = replacement.rows[0];
      // Keep the legacy settings aligned; never retain the deleted provider's
      // credential or certify the replacement using the previous test evidence.
      await client.query(
        `UPDATE ai_settings
         SET provider = $1, base_url = $2, model = $3, api_key_enc = $4,
             enabled = $5, updated_at = clock_timestamp(),
             last_test_at = NULL, last_test_ok = NULL, last_test_message = NULL
         WHERE id = 1`,
        [next.id, next.base_url, next.model, next.api_key_enc ?? null, next.enabled],
      );
    }
    return { ok: true as const, name: String(existing.name) };
  });
  if (!deletion.ok) return deletion;

  await recordAudit({
    action: "ai.provider.delete",
    entity: "ai_providers",
    entityId: id,
    entityLabel: deletion.name,
    details: { providerId: id, name: deletion.name },
    actor,
    actorRole: actorRole ?? null,
  });

  return { ok: true };
}

export async function reorderAiProviders(
  orderedIds: string[],
  actor: string,
): Promise<void> {
  const pool = getPool();
  await withTransaction(pool, async (client) => {
    // Use the same registry write lock as saveAiProvider so concurrent
    // reorder/save operations cannot leave a partially applied priority list.
    await client.query("LOCK TABLE ai_providers IN SHARE ROW EXCLUSIVE MODE");
    for (let idx = 0; idx < orderedIds.length; idx++) {
      const result = await client.query(
        `UPDATE ai_providers SET priority = $1 WHERE id = $2`,
        [idx + 1, orderedIds[idx]],
      );
      if (result.rowCount !== 1) {
        throw new Error("تعذّر إعادة ترتيب مزود غير موجود.");
      }
    }
  });

  await recordAudit({
    action: "ai.providers.reorder",
    entity: "ai_providers",
    entityId: "order",
    entityLabel: "إعادة ترتيب الأولويات الاحتياطية",
    details: { orderedIds },
    actor,
  });
}

// ─── 3. اختبار الاتصال بالمزود ───────────────────────────────────────────────

export async function testAiProviderConnection(
  id: string,
  unsavedApiKey?: string,
  actor: string = "system",
  actorRole?: string | null,
  fetchImpl?: typeof fetch,
): Promise<AiTestOutcome> {
  // Read the transport and its precise save revision in one snapshot. Do not
  // round PostgreSQL timestamps through Date or expose this revision in views.
  const { rows } = await getPool().query<any>(
    `SELECT *, updated_at::text AS saved_revision FROM ai_providers WHERE id = $1`,
    [id],
  );
  if (rows.length === 0) {
    return { ok: false, message: "المزود غير موجود.", latencyMs: 0 };
  }
  const provider = mapRowToConfig(rows[0]);
  const savedRevision: unknown = rows[0].saved_revision;
  const usesUnsavedKey = Boolean(unsavedApiKey?.trim());
  if (!usesUnsavedKey && (typeof savedRevision !== "string" || !savedRevision.trim())) {
    return { ok: false, message: "تعذّر التحقق من إصدار إعدادات المزود؛ احفظ الإعدادات ثم أعد الاختبار.", latencyMs: 0 };
  }
  const testConfig: AiProviderConfig = {
    ...provider,
    apiKeyEnc: usesUnsavedKey
      ? encryptSecret(unsavedApiKey!.trim())
      : provider.apiKeyEnc,
  };

  const adapter = getProviderAdapter(testConfig.protocolType);
  let outcome = await adapter.testConnection(testConfig, fetchImpl);

  // A temporary key can be tested, but its result is not evidence about the saved credential.
  if (!usesUnsavedKey) {
    const persisted = await getPool().query(
      `UPDATE ai_providers
       SET last_test_at = NOW(),
           last_test_ok = $1,
           last_test_message = $2,
           last_test_latency = $3
       WHERE id = $4 AND api_key_enc IS NOT DISTINCT FROM $5
         AND protocol_type = $6 AND base_url = $7 AND model = $8
         AND api_endpoint IS NOT DISTINCT FROM $9
         AND organization_id IS NOT DISTINCT FROM $10
         AND COALESCE(custom_headers::jsonb, '{}'::jsonb) = $11::jsonb
         AND COALESCE(timeout_ms, 30000) = $12
         AND COALESCE(max_tokens, 2048) = $13
         AND COALESCE(temperature, 0.2) = $14
         AND updated_at::text = $15`,
      [outcome.ok, outcome.message, outcome.latencyMs, id, provider.apiKeyEnc,
        provider.protocolType, provider.baseUrl, provider.model, provider.apiEndpoint ?? null,
        provider.organizationId ?? null, JSON.stringify(provider.customHeaders ?? {}),
        provider.timeoutMs, provider.maxTokens, provider.temperature, savedRevision],
    );
    if (persisted.rowCount !== 1) {
      outcome = { ok: false, message: "تغيّرت إعدادات المزود أثناء الاختبار؛ أعد الاختبار بالإعدادات الحالية.", latencyMs: outcome.latencyMs };
    }
  }

  await recordAudit({
    action: "ai.provider.test",
    entity: "ai_providers",
    entityId: id,
    entityLabel: provider.name,
    details: {
      providerId: id,
      usesUnsavedKey,
      ok: outcome.ok,
      latencyMs: outcome.latencyMs,
      message: outcome.message,
    },
    actor,
    actorRole: actorRole ?? null,
  });

  return outcome;
}

// ─── 4. السلسلة الاحتياطية (Fallback Chain Execution) ─────────────────────────

export async function executeAiChatWithFallback(
  options: AiChatOptions,
  fetchImpl?: typeof fetch,
): Promise<FallbackChatResult> {
  const started = Date.now();
  /* (TD-06) تعذّر قراءة المزودين ليس «لا مزود مفعّل»: يُسجَّل ويُقال كما هو. */
  let providers: AiProviderConfig[];
  try {
    providers = await listAiProviders();
  } catch (error) {
    logRegistryFailure("list providers")(error);
    return {
      ok: false, content: "", model: "none", latencyMs: Date.now() - started,
      providerId: "none", providerName: "none", fallbackChainUsed: [],
      error: AI_PROVIDERS_UNREADABLE,
    };
  }
  const enabledProviders = providers.filter((p) => p.enabled);

  const fallbackChainUsed: string[] = [];

  // ترتيب المزودين: الافتراضي أولاً إن وجد، ثم الأولوية التصاعدية
  const sorted = [...enabledProviders].sort((a, b) => {
    if (a.isDefault && !b.isDefault) return -1;
    if (!a.isDefault && b.isDefault) return 1;
    return a.priority - b.priority;
  });

  for (const provider of sorted) {
    fallbackChainUsed.push(provider.name);
    const adapter = getProviderAdapter(provider.protocolType);

    try {
      const result = await adapter.chat(
        {
          messages: options.messages,
          maxTokens: options.maxTokens,
          temperature: options.temperature,
          timeoutMs: options.timeoutMs ?? provider.timeoutMs,
          fetchImpl,
        },
        provider,
      );

      if (result.ok && result.content.trim()) {
        return {
          ...result,
          providerId: provider.id,
          providerName: provider.name,
          fallbackChainUsed,
        };
      }
      // فشل المزود الحالي (رمز خطأ أو رصيد أو غيره) ➔ الانتقال للمزود التالي في السلسلة
    } catch {
      // استثناء شبكة أو timeout ➔ الانتقال للمزود التالي
    }
  }

  /* (P2-FIX-3) نهاية السلسلة آمنة: نفاد المزودين الخارجيين ⇒ ok:false.
     **لا محرك داخلي بسياقٍ مصطنع**: كان هنا fallback يستدعي
     generateDentalExpertReply بـ{ userRole:"admin", canViewAllPatients:true,
     canViewFinancials:true } — اختراع سياق امتيازيّ يرقّي كل متصلٍ إلى مديرٍ
     يرى كل المرضى والمالية، ويُعيد أنظمة الأدوية الثابتة القديمة. المحرك
     المحلي المُصرّح به يعيش في processAssistantQuery بسياق المتصل الحقيقي
     وببوابة السياسة المركزية — ومسار /api/ai/chat يحتفظ بردّه المُصرّح به
     عندما تعيد هذه الدالة ok:false. */
  return {
    ok: false,
    content: "",
    model: "none",
    latencyMs: Date.now() - started,
    providerId: "none",
    providerName: "none",
    fallbackChainUsed,
    error: "فشل جميع مزودي الذكاء الاصطناعي الخارجيين.",
  };
}
