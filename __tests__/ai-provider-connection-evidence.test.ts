import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveAiProvider, testAiProviderConnection, toAiProviderView } from "../lib/ai-providers/registry";
import type { AiProviderConfig } from "../lib/ai-providers/types";

const { query, audit, testConnection, encryptSecret, decryptSecret } = vi.hoisted(() => ({
  query: vi.fn(), audit: vi.fn(), testConnection: vi.fn(), encryptSecret: vi.fn(), decryptSecret: vi.fn(),
}));
vi.mock("../lib/db", () => ({ getPool: () => ({ query }), recordAudit: audit }));
vi.mock("../lib/secretbox", () => ({
  encryptSecret, decryptSecret, maskKey: vi.fn(),
}));
vi.mock("../lib/ai-providers/adapters", () => ({
  getProviderAdapter: () => ({ testConnection }),
}));

const row = {
  id: "synthetic-openai", name: "OpenAI", protocol_type: "openai-responses",
  base_url: "https://api.openai.com/v1", api_endpoint: null,
  model: "synthetic-model", api_key_enc: "synthetic-saved-ciphertext",
  organization_id: null, custom_headers: {}, timeout_ms: 30000, max_tokens: 2048,
  temperature: 0.2, enabled: true, is_default: false, priority: 10, last_test_ok: null,
  connection_revision: "2026-12-15 04:00:00.123456+00",
};
const outcome = { ok: true, message: "synthetic READY", latencyMs: 20 };

describe("provider connection evidence belongs to saved configuration", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    query.mockResolvedValue({ rows: [row], rowCount: 1 });
    audit.mockResolvedValue(undefined);
    testConnection.mockResolvedValue(outcome);
    encryptSecret.mockReturnValue("synthetic-temporary-ciphertext");
    decryptSecret.mockReturnValue("synthetic-saved-credential");
  });

  it("returns temporary-key result without writing saved connection status", async () => {
    const result = await testAiProviderConnection(row.id, "synthetic-unsaved-key");
    expect(result).toEqual({ ...outcome, message: outcome.message + " — اختبار مفتاح مؤقت فقط؛ لم يُعتمد المفتاح المحفوظ." });
    expect(outcome.message).toBe("synthetic READY");
    expect(testConnection.mock.calls[0][0].apiKeyEnc).toBe("synthetic-temporary-ciphertext");
    expect(query).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: true, ok: true });
  });

  it.each(["", "  ", "\t\n"])("rejects blank temporary overrides without a paid probe or saved evidence: %j", async (key) => {
    const result = await testAiProviderConnection(row.id, key);
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(query).not.toHaveBeenCalled();
    expect(testConnection).not.toHaveBeenCalled();
    expect(encryptSecret).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([true, false])("suppresses a provider message echoing the temporary credential (ok=%s)", async (ok) => {
    const key = "synthetic-unrecognized-credential";
    testConnection.mockResolvedValue({ ok, message: "Provider echoed " + key, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id, key);
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: true, ok: false });
    expect(JSON.stringify(audit.mock.calls)).not.toContain(key);
  });

  it.each([true, false])("suppresses saved-credential echoes before persistence and audit (ok=%s)", async (ok) => {
    const key = "synthetic-saved-credential";
    testConnection.mockResolvedValue({ ok, message: "Provider echoed " + key, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id);
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    expect(decryptSecret).toHaveBeenCalledWith(row.api_key_enc);
    expect(query.mock.calls[1][1].slice(0, 3)).toEqual([false, result.message, 20]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: false, ok: false, message: result.message });
    expect(JSON.stringify([query.mock.calls, audit.mock.calls])).not.toContain(key);
  });

  it.each(["DATABASE_URL was unavailable", "Provider echoed sk-syntheticPreviousCredential123", " \t\n "])("rejects unsafe fresh diagnostics before persistence and audit: %j", async (message) => {
    testConnection.mockResolvedValue({ ok: true, message, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id);
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    expect(query.mock.calls[1][1].slice(0, 3)).toEqual([false, result.message, 20]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: false, message: result.message });
  });

  it.each([false, true])("rejects a normalized credential echo before truncation (temporary=%s)", async (temporary) => {
    const key = "synthetic credential tail";
    decryptSecret.mockReturnValue(key);
    const message = "x".repeat(145) + " synthetic\ncredential tail";
    testConnection.mockResolvedValue({ ok: true, message, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id, temporary ? key : undefined);
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    if (temporary) expect(query).toHaveBeenCalledTimes(1);
    else expect(query.mock.calls[1][1].slice(0, 3)).toEqual([false, result.message, 20]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: false, message: result.message });
  });

  it.each([false, true])("rejects whitespace-split credential evidence before truncation (temporary=%s)", async (temporary) => {
    const key = "synthetic-saved-credential";
    const message = "x".repeat(145) + " " + key.slice(0, 12) + "\n" + key.slice(12);
    testConnection.mockResolvedValue({ ok: true, message, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id, temporary ? key : undefined);
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    if (temporary) expect(query).toHaveBeenCalledTimes(1);
    else expect(query.mock.calls[1][1].slice(0, 3)).toEqual([false, result.message, 20]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: false, message: result.message });
  });

  it("normalizes and bounds fresh diagnostics before persistence and audit", async () => {
    const message = "  synthetic\nREADY\t " + "x".repeat(200);
    const expected = ("synthetic READY " + "x".repeat(200)).slice(0, 159) + "…";
    testConnection.mockResolvedValue({ ok: true, message, latencyMs: 20 });
    const result = await testAiProviderConnection(row.id);
    expect(result).toEqual({ ok: true, message: expected, latencyMs: 20 });
    expect(query.mock.calls[1][1].slice(0, 3)).toEqual([true, expected, 20]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: true, message: expected });
  });

  it("rejects unsafe temporary diagnostics without persisting saved evidence", async () => {
    testConnection.mockResolvedValue({ ok: true, message: "DATABASE_URL was unavailable", latencyMs: 20 });
    const result = await testAiProviderConnection(row.id, "synthetic-unsaved-key");
    expect(result).toEqual({ ok: false, message: "تعذّر اعتماد نتيجة الاختبار بأمان.", latencyMs: 20 });
    expect(query).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: true, ok: false, message: result.message });
  });

  it("does not persist a successful probe when the saved credential cannot be checked", async () => {
    decryptSecret.mockImplementation(() => { throw new Error("synthetic-sensitive-error"); });
    const result = await testAiProviderConnection(row.id);
    expect(result.ok).toBe(false);
    expect(query.mock.calls[1][1][0]).toBe(false);
    expect(JSON.stringify([result, query.mock.calls, audit.mock.calls])).not.toContain("synthetic-sensitive-error");
  });

  const historical: AiProviderConfig = {
    id: row.id, name: row.name, protocolType: "openai-responses",
    baseUrl: row.base_url, model: row.model, models: [],
    apiKeyEnc: row.api_key_enc, enabled: true, isDefault: false, priority: 10,
    timeoutMs: 30000, maxTokens: 2048, temperature: 0.2,
    lastTestAt: new Date("2026-12-15T00:00:00Z"), lastTestOk: true, lastTestLatency: 20,
    lastTestMessage: "synthetic READY",
  };

  it.each([true, false])("hides historical evidence echoing the saved key (ok=%s)", (ok) => {
    const key = "synthetic-saved-credential";
    const config = { ...historical, lastTestOk: ok, lastTestMessage: "Historical echo " + key };
    const view = toAiProviderView(config);
    expect(view).toMatchObject({ lastTestOk: null, lastTestAt: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
    expect(JSON.stringify(view)).not.toContain(key);
    expect(config.lastTestMessage).toContain(key);
  });

  it("hides a normalized historical credential echo before display truncation", () => {
    decryptSecret.mockReturnValue("synthetic credential tail");
    const view = toAiProviderView({
      ...historical, lastTestMessage: "x".repeat(145) + " synthetic\ncredential tail",
    });
    expect(view).toMatchObject({ lastTestOk: null, lastTestAt: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
  });

  it("hides whitespace-split historical credential evidence without rewriting it", () => {
    const key = "synthetic-saved-credential";
    const message = "x".repeat(145) + " " + key.slice(0, 12) + "\n" + key.slice(12);
    const config = { ...historical, lastTestMessage: message };
    expect(toAiProviderView(config)).toMatchObject({ lastTestOk: null, lastTestAt: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
    expect(config.lastTestMessage).toBe(message);
  });

  it("hides unverifiable historical evidence if decryption fails", () => {
    decryptSecret.mockImplementation(() => { throw new Error("synthetic-sensitive-error"); });
    const view = toAiProviderView(historical);
    expect(view).toMatchObject({ lastTestOk: null, lastTestAt: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
    expect(JSON.stringify(view)).not.toContain("synthetic-sensitive-error");
  });

  it.each([null, row.api_key_enc])("rejects a historical rotated-key echo regardless of saved key: %s", (apiKeyEnc) => {
    const previousKey = "sk-syntheticPreviousCredential123";
    const config = { ...historical, apiKeyEnc, lastTestMessage: "Provider echoed " + previousKey };
    const view = toAiProviderView(config);
    expect(view).toMatchObject({ lastTestAt: null, lastTestOk: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
    expect(JSON.stringify(view)).not.toContain(previousKey);
    expect(config.lastTestMessage).toContain(previousKey);
  });

  it("rejects internal historical provider diagnostics without a saved key", () => {
    const view = toAiProviderView({ ...historical, apiKeyEnc: null, lastTestMessage: "DATABASE_URL was unavailable" });
    expect(view).toMatchObject({ lastTestOk: null, lastTestAt: null, lastTestLatency: null,
      lastTestMessage: "تعذّر اعتماد نتيجة الاختبار بأمان." });
  });

  it("preserves a safe historical result for a readable saved credential", () => {
    expect(toAiProviderView(historical)).toMatchObject({
      lastTestOk: true, lastTestAt: "2026-12-15T00:00:00.000Z",
      lastTestLatency: 20, lastTestMessage: "synthetic READY",
    });
  });

  it("returns the normalized single-line historical diagnostic instead of its raw text", () => {
    const config = { ...historical, lastTestMessage: "  synthetic\nREADY\t  verified  " };
    expect(toAiProviderView(config)).toMatchObject({
      lastTestOk: true, lastTestMessage: "synthetic READY verified",
    });
    expect(config.lastTestMessage).toContain("\n");
  });

  it("bounds the returned historical diagnostic to the sanitizer limit", () => {
    const message = "synthetic " + "x".repeat(200);
    const view = toAiProviderView({ ...historical, lastTestMessage: message });
    expect(view.lastTestMessage).toBe(message.slice(0, 159) + "…");
    expect(view.lastTestOk).toBe(true);
  });

  it("does not expose whitespace-only historical diagnostics", () => {
    expect(toAiProviderView({ ...historical, lastTestMessage: " \n\t " }).lastTestMessage).toBeNull();
  });

  it("persists saved-key evidence only under matching transport configuration", async () => {
    expect(await testAiProviderConnection(row.id)).toEqual(outcome);
    expect(testConnection.mock.calls[0][0].apiKeyEnc).toBe(row.api_key_enc);
    expect(query).toHaveBeenCalledTimes(2);
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain("api_key_enc IS NOT DISTINCT FROM $5");
    expect(sql).toContain("protocol_type = $6 AND base_url = $7 AND model = $8");
    expect(sql).toContain("api_endpoint IS NOT DISTINCT FROM $9");
    expect(sql).toContain("custom_headers::jsonb");
    expect(sql).toContain("enabled = $15::boolean");
    expect(sql).toContain("updated_at IS NOT DISTINCT FROM $16");
    expect(params).toEqual([true, outcome.message, 20, row.id, row.api_key_enc,
      row.protocol_type, row.base_url, row.model, null, null, "{}", 30000, 2048, 0.2, row.enabled, row.connection_revision]);
    expect(audit.mock.calls[0][0].details).toMatchObject({ usesUnsavedKey: false });
  });

  it("rejects a stale success when the guarded update affects no row", async () => {
    query.mockResolvedValueOnce({ rows: [row], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const result = await testAiProviderConnection(row.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("أعد الاختبار");
    expect(result.latencyMs).toBe(outcome.latencyMs);
    expect(audit.mock.calls[0][0].details).toMatchObject({ ok: false });
  });

  it("uses effective defaults for legacy rows with nullable transport settings", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...row, timeout_ms: null, max_tokens: null, temperature: null }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    expect(await testAiProviderConnection(row.id)).toEqual(outcome);
    expect(testConnection.mock.calls[0][0]).toMatchObject({
      timeoutMs: 30000, maxTokens: 2048, temperature: 0.2,
    });
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain("COALESCE(timeout_ms, 30000) = $12");
    expect(sql).toContain("COALESCE(max_tokens, 2048) = $13");
    expect(sql).toContain("COALESCE(temperature, 0.2) = $14");
    expect(params.slice(11)).toEqual([30000, 2048, 0.2, row.enabled, row.connection_revision]);
  });

  it("invalidates prior connection evidence when saving configuration", async () => {
    await saveAiProvider({
      id: row.id, name: row.name, protocolType: "openai-responses",
      baseUrl: row.base_url, model: row.model,
    }, "synthetic-owner");
    const [sql] = query.mock.calls[0];
    for (const field of ["last_test_at", "last_test_ok", "last_test_message", "last_test_latency"]) {
      expect(sql).toContain(field + " = NULL");
    }
  });
});
