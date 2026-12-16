/**
 * سجل مزودي الذكاء الاصطناعي المركزي (Dynamic AI Provider Registry)
 *
 * يتولى:
 * 1. إدارة المزودين وحفظهم مشفرين في قاعدة البيانات
 * 2. السلسلة الاحتياطية الذكية (Fallback Chain Execution)
 * 3. حماية وتشفير المفاتيح وعدم كشفها للواجهة
 * 4. ربط المحولات (Adapters)
 */

import { getPool, insertAuditRow, recordAudit } from "../db";
import { encryptSecret, maskKey, decryptSecret } from "../secretbox";
import { sanitizeProviderDetail } from "../redact";
import { sanitizeCustomHeaders, validateOutboundUrl } from "../safe-outbound-url";
import type {
  AiProviderConfig,
  AiProviderInput,
  AiProviderView,
  FallbackChatResult,
} from "./types";
import { getProviderAdapter, hasAdapterOwnedHeader, validateOpenAiEndpointConfiguration } from "./adapters";
import type { AiChatMessage, AiChatOptions, AiTestOutcome } from "../ai";
import { AI_PROTOCOL_LABELS } from "./types";

// Persisted rows can predate request validation; never reinterpret an unknown
// protocol as OpenAI-compatible and dispatch its saved credential.
function hasKnownProviderProtocol(protocol: unknown): boolean {
  return typeof protocol === "string" && Object.prototype.hasOwnProperty.call(AI_PROTOCOL_LABELS, protocol);
}

// ─── 1. استرجاع المزودين وتكوين المزود الأساسي ───────────────────────────────

export async function seedGeminiProviderIfMissing(pool: any): Promise<void> {
  // A whitespace-only primary value must not hide a configured fallback key.
  const envKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!envKey) return;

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
        WHERE (ai_providers.api_key_enc IS NULL OR ai_providers.api_key_enc = '')
          AND ai_providers.protocol_type = 'google-gemini'
          AND ai_providers.base_url = 'https://generativelanguage.googleapis.com'
          AND ai_providers.api_endpoint IS NULL`,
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
 * تُبتلع صامتة — تُسجَّل بوسمٍ ثابت للعملية دون نص الاستثناء (بلا مفاتيح ولا بيانات).
 */
function logRegistryFailure(step: string): (error: unknown) => null {
  // Driver errors can embed SQL details, credentials or row contents in message.
  // Keep the fixed operation tag, never the raw exception or its message.
  return () => {
    console.error(`[ai-providers] ${step} failed`);
    return null;
  };
}

/** Read only the readiness bit; never select, decrypt, or return the secret here. */
export async function hasEnabledRegistryProviderKey(): Promise<boolean> {
  const { rows } = await getPool().query<{ ready: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM ai_providers
       WHERE enabled = TRUE AND NULLIF(BTRIM(api_key_enc), '') IS NOT NULL
         AND protocol_type = ANY($1::text[])
     ) AS ready`,
    [Object.keys(AI_PROTOCOL_LABELS)],
  );
  return rows[0]?.ready === true;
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

// Check the full normalized diagnostic before the display limit can cut a
// credential in half. The shared sanitizer rejects oversized/unsafe input.
function diagnosticEchoesCredential(message: string | null | undefined, key: string | undefined): boolean {
  if (!message || !key) return false;
  const normalized = sanitizeProviderDetail(message, 1000);
  const compactKey = key.replace(/\s+/gu, "");
  // Match long credentials wrapped across lines, as at the adapter boundary.
  return message.includes(key) || Boolean(normalized?.includes(key))
    || (compactKey.length >= 16 && message.replace(/\s+/gu, "").includes(compactKey));
}

export function toAiProviderView(config: AiProviderConfig): AiProviderView {
  // Previous environment seeding fabricated this exact success message without a network call.
  const unverifiedLegacySeed = config.id === "google-gemini"
    && config.lastTestMessage === "الاتصال ناجح ومعتمد — النموذج gemini-2.5-flash";
  const unsupportedProtocol = !hasKnownProviderProtocol(config.protocolType);
  // Older persisted diagnostics predate the write-side credential echo guard.
  // Check them at the read boundary without rewriting historical records.
  // Historical messages can contain a previously rotated key or internal details.
  // Use the shared provider diagnostic filter even if no saved key remains.
  const safeStoredMessage = sanitizeProviderDetail(config.lastTestMessage);
  let unsafeStoredEvidence = Boolean(config.lastTestMessage?.trim() &&
    safeStoredMessage === null);
  let keyMasked = "";
  if (config.apiKeyEnc) {
    try {
      const key = decryptSecret(config.apiKeyEnc);
      keyMasked = maskKey(key);
      unsafeStoredEvidence = unsafeStoredEvidence || diagnosticEchoesCredential(config.lastTestMessage, key);
    } catch {
      keyMasked = "•••••••• (محفوظ)";
      unsafeStoredEvidence = unsafeStoredEvidence || Boolean(config.lastTestMessage || config.lastTestAt || config.lastTestOk != null);
    }
  }
  const unverifiedTest = unsupportedProtocol || unverifiedLegacySeed || unsafeStoredEvidence;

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
    lastTestAt: !unverifiedTest && config.lastTestAt ? config.lastTestAt.toISOString() : null,
    lastTestOk: unverifiedTest ? null : (config.lastTestOk ?? null),
    lastTestMessage: unsupportedProtocol ? "نوع بروتوكول المزود غير مدعوم." :
      unverifiedLegacySeed ? "لم يُثبت الاتصال بعد — أعد اختبار المزود." :
      unsafeStoredEvidence ? "تعذّر اعتماد نتيجة الاختبار بأمان." : safeStoredMessage,
    lastTestLatency: unverifiedTest ? null : (config.lastTestLatency ?? null),
    createdAt: config.createdAt ? config.createdAt.toISOString() : null,
    updatedAt: config.updatedAt ? config.updatedAt.toISOString() : null,
    updatedBy: config.updatedBy ?? null,
  };
}

// ─── 2. التحقق والحفظ ─────────────────────────────────────────────────────────

export function validateProviderInput(input: AiProviderInput): string | null {
  // JSON callers are not protected by TypeScript's interface. Reject malformed
  // field types before trim(), SQL, or any change to a saved credential.
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return "بيانات المزود غير صالحة.";
  }
  for (const value of [input.id, input.name, input.protocolType, input.baseUrl, input.model, input.apiKey]) {
    if (value !== undefined && typeof value !== "string") return "بيانات المزود غير صالحة.";
  }
  for (const value of [input.apiEndpoint, input.organizationId]) {
    if (value != null && typeof value !== "string") return "بيانات المزود غير صالحة.";
  }
  if (input.models !== undefined &&
      (!Array.isArray(input.models) || input.models.some(model => typeof model !== "string"))) {
    return "قائمة النماذج غير صالحة.";
  }
  for (const value of [input.enabled, input.isDefault]) {
    if (value !== undefined && typeof value !== "boolean") return "بيانات المزود غير صالحة.";
  }
  // Validate before saveAiProvider can clear another provider's default flag.
  // PostgreSQL stores priority as a signed INTEGER; retain that existing range.
  if (input.priority !== undefined &&
      (!Number.isInteger(input.priority) || input.priority < -2147483648 || input.priority > 2147483647)) {
    return "أولوية المزود غير صالحة.";
  }
  // task_models is JSONB, so the database alone cannot enforce this map's shape.
  if (input.taskModels != null &&
      (typeof input.taskModels !== "object" || Array.isArray(input.taskModels) ||
        Object.values(input.taskModels).some(value => typeof value !== "string"))) {
    return "نماذج المهام غير صالحة.";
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
  const endpointError = validateOpenAiEndpointConfiguration(input.protocolType, base, input.apiEndpoint);
  if (endpointError) return endpointError;
  /* ترويسات المزود المخصصة: المحجوبة (Host/Cookie/Transfer-Encoding/…)
     تُرفض هنا — قبل أن تصل يوماً إلى fetch. */
  const headerCheck = sanitizeCustomHeaders(input.customHeaders);
  if (!headerCheck.ok) {
    return headerCheck.reason ?? "ترويسات مخصصة غير صالحة.";
  }
  if (hasAdapterOwnedHeader(input.protocolType, headerCheck.headers)) {
    return "ترويسة مخصصة تتعارض مع ترويسة يديرها محول المزود.";
  }
  const model = input.model?.trim();
  if (!model || !/^[A-Za-z0-9._:/-]{1,120}$/.test(model)) {
    return "اسم النموذج الافتراضي غير صالح (1-120 حرفاً).";
  }
  if (input.apiKey !== undefined && input.apiKey.trim().length > 0 && input.apiKey.trim().length < 4) {
    return "مفتاح API قصير جداً.";
  }
  if (input.timeoutMs !== undefined && (!Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 120000)) {
    return "مهلة الاتصال (Timeout) يجب أن تتراوح بين 1000 و 120000 مللي ثانية.";
  }
  if (input.maxTokens !== undefined && (!Number.isInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 128000)) {
    return "أقصى عدد للرموز (Max Tokens) يجب أن يكون بين 1 و 128000.";
  }
  if (input.temperature !== undefined && (!Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2)) {
    return "درجة العشوائية (Temperature) يجب أن تكون بين 0 و 2.";
  }
  return null;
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
  if (isDefault) {
    // إلغاء تعيين كافتراضي عن باقي المزودين
    await pool.query(`UPDATE ai_providers SET is_default = FALSE WHERE id <> $1`, [id]);
  }

  const result = await pool.query(
    `INSERT INTO ai_providers (
       id, name, protocol_type, base_url, api_endpoint, model, models,
       api_key_enc, organization_id, custom_headers, timeout_ms, max_tokens,
       temperature, enabled, is_default, priority, task_models,
       updated_by, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW())
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       protocol_type = EXCLUDED.protocol_type,
       base_url = EXCLUDED.base_url,
       api_endpoint = EXCLUDED.api_endpoint,
       model = EXCLUDED.model,
       models = EXCLUDED.models,
       -- Reuse a saved credential only within the same outbound boundary.
       api_key_enc = CASE
         WHEN EXCLUDED.api_key_enc IS NOT NULL THEN EXCLUDED.api_key_enc
         WHEN ai_providers.protocol_type = EXCLUDED.protocol_type
           AND ai_providers.base_url = EXCLUDED.base_url
           AND ai_providers.api_endpoint IS NOT DISTINCT FROM EXCLUDED.api_endpoint
         THEN ai_providers.api_key_enc
         ELSE NULL
       END,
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
       updated_at = NOW()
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

  // تحديث ai_settings القديم إن كان هذا هو المزود الافتراضي (للتوافق الرجعي الكامل)
  if (isDefault) {
    // The legacy transport always uses Bearer /chat/completions and cannot
    // represent a different protocol, endpoint, organization or custom headers.
    // Preserve the registry credential, but never copy it across that boundary.
    const legacyCanRepresentBoundary = input.protocolType === "openai-compatible"
      && (!input.apiEndpoint?.trim() || input.apiEndpoint.trim() === "/chat/completions")
      && !input.organizationId?.trim()
      && Object.keys(input.customHeaders ?? {}).length === 0;
    await pool.query(
      `UPDATE ai_settings
       SET provider = $1, base_url = $2, model = $3,
           api_key_enc = $4,
           enabled = $5, updated_at = NOW(),
           last_test_at = NULL, last_test_ok = NULL, last_test_message = NULL
       WHERE id = 1`,
      // Clear the legacy key when its transport cannot faithfully represent
      // the selected provider. Do not alter the registry's actual credential.
      [id, baseUrl, model, legacyCanRepresentBoundary ? (result.rows[0].api_key_enc ?? null) : null, input.enabled !== false],
    ).catch(logRegistryFailure("sync legacy ai_settings"));
  }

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
  const existing = await getAiProvider(id);
  if (!existing) {
    return { ok: false, message: "المزود غير موجود." };
  }

  const all = await listAiProviders();
  if (all.length <= 1) {
    return { ok: false, message: "لا يمكن حذف المزود الوحيد في النظام." };
  }

  await pool.query(`DELETE FROM ai_providers WHERE id = $1`, [id]);

  // إذا حُذف المزود الافتراضي، تعيين المزود الأول بدلاً منه
  if (existing.isDefault) {
    await pool.query(`
      UPDATE ai_providers
      SET is_default = TRUE
      WHERE id = (SELECT id FROM ai_providers ORDER BY priority ASC LIMIT 1)
    `);
  }

  await recordAudit({
    action: "ai.provider.delete",
    entity: "ai_providers",
    entityId: id,
    entityLabel: existing.name,
    details: { providerId: id, name: existing.name },
    actor,
    actorRole: actorRole ?? null,
  });

  return { ok: true };
}

export async function reorderAiProviders(
  orderedIds: string[],
  actor: string,
): Promise<void> {
  // The registry can also be called directly, not only through the HTTP guard.
  if (orderedIds.length === 0 || new Set(orderedIds).size !== orderedIds.length ||
      orderedIds.some(id => typeof id !== "string" || !id || id.trim() !== id)) {
    throw new Error("Invalid provider order");
  }
  const pool = getPool();
  const apply = async (client: import("../db").DbClient) => {
    // Lock in a consistent order before updating. A missing/deleted ID must not
    // leave the other providers partially reordered or produce a success audit.
    const locked = await client.query<{ id: string }>(
      `SELECT id FROM ai_providers WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`,
      [orderedIds],
    );
    if (locked.rows.length !== orderedIds.length) {
      throw new Error("Unknown provider in order");
    }
    for (let idx = 0; idx < orderedIds.length; idx++) {
      const updated = await client.query<{ id: string }>(
        `UPDATE ai_providers SET priority = $1 WHERE id = $2 RETURNING id`,
        [idx + 1, orderedIds[idx]],
      );
      if (updated.rows.length !== 1) throw new Error("Provider reorder incomplete");
    }

    // Use the same transaction: the audit is not a best-effort second write.
    await insertAuditRow(client, {
      action: "ai.providers.reorder",
      entity: "ai_providers",
      entityId: "order",
      entityLabel: "إعادة ترتيب الأولويات الاحتياطية",
      details: { orderedIds },
      actor,
    });
  };
  // The local pool shares one physical session; its native transaction owns
  // that session exclusively, unlike a checked-out PostgreSQL client.
  if (pool.exclusiveLocalTransaction) {
    await pool.exclusiveLocalTransaction(apply);
    return;
  }
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await apply(client);
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

// ─── 3. اختبار الاتصال بالمزود ───────────────────────────────────────────────

export async function testAiProviderConnection(
  id: string,
  unsavedApiKey?: string,
  actor: string = "system",
  actorRole?: string | null,
  fetchImpl?: typeof fetch,
): Promise<AiTestOutcome> {
  // Only omission requests the saved key. A blank temporary override must
  // never trigger a paid probe or update evidence for a different credential.
  if (unsavedApiKey !== undefined && (typeof unsavedApiKey !== "string" || !unsavedApiKey.trim())) {
    return { ok: false, message: "مفتاح الاختبار المؤقت غير صالح.", latencyMs: 0 };
  }
  // Read configuration and exact database timestamp in one snapshot.
  // A JS Date would discard PostgreSQL's sub-millisecond precision.
  const { rows } = await getPool().query<any>(
    `SELECT *, updated_at::text AS connection_revision FROM ai_providers WHERE id = $1`,
    [id],
  );
  if (rows.length === 0) {
    return { ok: false, message: "المزود غير موجود.", latencyMs: 0 };
  }
  const provider = mapRowToConfig(rows[0]);
  const connectionRevision = rows[0].connection_revision ?? null;

  if (!hasKnownProviderProtocol(provider.protocolType)) {
    return { ok: false, message: "نوع بروتوكول المزود غير مدعوم.", latencyMs: 0 };
  }

  const usesUnsavedKey = unsavedApiKey !== undefined;
  const testConfig: AiProviderConfig = {
    ...provider,
    apiKeyEnc: usesUnsavedKey
      ? encryptSecret(unsavedApiKey!.trim())
      : provider.apiKeyEnc,
  };

  const adapter = getProviderAdapter(testConfig.protocolType);
  let outcome = await adapter.testConnection(testConfig, fetchImpl);
  // A provider can echo arbitrary credentials not covered by format-based
  // redaction. Check the actual credential used before returning or persisting
  // diagnostic evidence; never log a decryption failure.
  let testedKey = usesUnsavedKey ? unsavedApiKey!.trim() : undefined;
  let credentialCheckFailed = false;
  if (!usesUnsavedKey && provider.apiKeyEnc) {
    try {
      testedKey = decryptSecret(provider.apiKeyEnc);
    } catch {
      credentialCheckFailed = true;
    }
  }
  const safeMessage = sanitizeProviderDetail(outcome.message);
  if (credentialCheckFailed || safeMessage === null ||
      diagnosticEchoesCredential(outcome.message, testedKey)) {
    outcome = { ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: outcome.latencyMs };
  } else {
    // Apply the same diagnostic boundary to fresh evidence before the response,
    // stored result, or audit can consume it, not only when reading history.
    outcome = { ...outcome, message: safeMessage };
  }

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
         AND enabled = $15::boolean
         AND updated_at IS NOT DISTINCT FROM $16`,
      [outcome.ok, outcome.message, outcome.latencyMs, id, provider.apiKeyEnc,
        provider.protocolType, provider.baseUrl, provider.model, provider.apiEndpoint ?? null,
        provider.organizationId ?? null, JSON.stringify(provider.customHeaders ?? {}),
        provider.timeoutMs, provider.maxTokens, provider.temperature, provider.enabled, connectionRevision],
    );
    if (persisted.rowCount !== 1) {
      outcome = { ok: false, message: "تغيّرت إعدادات المزود أثناء الاختبار؛ أعد الاختبار بالإعدادات الحالية.", latencyMs: outcome.latencyMs };
    }
  } else if (outcome.ok) {
    outcome = { ...outcome, message: outcome.message + " — اختبار مفتاح مؤقت فقط؛ لم يُعتمد المفتاح المحفوظ." };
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
    if (!hasKnownProviderProtocol(provider.protocolType)) {
      console.error("[ai-providers] unsupported stored protocol");
      continue;
    }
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
