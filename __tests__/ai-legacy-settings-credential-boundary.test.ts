import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const mocks = vi.hoisted(() => ({ query: vi.fn(), recordAudit: vi.fn(), testConnection: vi.fn() }));
vi.mock("../lib/db", () => ({
  getPool: () => ({ query: mocks.query }),
  recordAudit: mocks.recordAudit,
}));
vi.mock("../lib/secretbox", () => ({
  encryptSecret: (value: string) => "synthetic-encrypted:" + value,
  decryptSecret: (value: string) => value,
  maskKey: () => "masked",
}));
vi.mock("../lib/ai-providers/adapters", () => ({
  OpenAiCompatibleAdapter: class { testConnection = mocks.testConnection; },
}));
import { getAiSettings, saveAiSettings, testAiConnection, type AiSettingsInput } from "../lib/ai";

describe("legacy AI settings credential boundary on isolated PGlite", () => {
  let db: PGlite;
  const base = "https://api.openai.com/v1";
  const settings: AiSettingsInput = {
    enabled: true, provider: "openai", baseUrl: base, model: "synthetic-model",
  };
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE ai_settings (
      id integer PRIMARY KEY, enabled boolean, provider text, base_url text,
      model text, api_key_enc text, updated_by text, updated_at timestamptz,
      last_test_at timestamptz, last_test_ok boolean, last_test_message text
    )`);
    mocks.query.mockImplementation(async (sql: string, params: unknown[]) => {
      const result = await db.query(sql, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    });
  }, 30000);
  beforeEach(async () => {
    mocks.recordAudit.mockClear();
    mocks.testConnection.mockReset();
    await db.exec("DELETE FROM ai_settings");
    await db.query(
      "INSERT INTO ai_settings (id, enabled, provider, base_url, model, api_key_enc, last_test_ok) VALUES (1, true, 'openai', $1, 'old-model', 'synthetic-old-ciphertext', true)",
      [base],
    );
  });
  afterAll(async () => { await db?.close(); });
  const current = async () => (await db.query(
    "SELECT enabled, provider, base_url, model, api_key_enc, last_test_ok FROM ai_settings WHERE id = 1",
  )).rows[0];

  it("preserves the saved key for a model-only change and invalidates old test evidence", async () => {
    await saveAiSettings(settings, "synthetic-admin");
    expect(await current()).toMatchObject({ model: "synthetic-model", api_key_enc: "synthetic-old-ciphertext", last_test_ok: null });
  });

  it.each([
    { provider: "custom" as const, baseUrl: base },
    { provider: "openai" as const, baseUrl: "https://example.com/v1" },
  ])("rejects enabling a different credential boundary: %j", async (changed) => {
    await expect(saveAiSettings({ ...settings, ...changed }, "synthetic-admin")).rejects.toThrow("credential");
    expect(await current()).toMatchObject({ provider: "openai", base_url: base, api_key_enc: "synthetic-old-ciphertext", last_test_ok: true });
    expect(mocks.recordAudit).not.toHaveBeenCalled();
  });

  it("clears the old credential if disabled while changing endpoint", async () => {
    await saveAiSettings({ ...settings, enabled: false, baseUrl: "https://example.com/v1" }, "synthetic-admin");
    expect(await current()).toMatchObject({ enabled: false, api_key_enc: null, last_test_ok: null });
  });

  it("allows explicitly supplied replacement credential for the new endpoint", async () => {
    await saveAiSettings({ ...settings, provider: "custom", baseUrl: "https://example.com/v1", apiKey: "synthetic-new-key" }, "synthetic-admin");
    expect(await current()).toMatchObject({ enabled: true, provider: "custom", api_key_enc: "synthetic-encrypted:synthetic-new-key", last_test_ok: null });
    expect(JSON.stringify(mocks.recordAudit.mock.calls)).not.toContain("synthetic-new-key");
  });

  it("rejects stale legacy connection evidence after settings are restored to the same values", async () => {
    await saveAiSettings(settings, "synthetic-admin");
    await db.exec("UPDATE ai_settings SET updated_at = '2026-12-15 04:00:00.123456+00' WHERE id = 1");
    mocks.testConnection.mockImplementationOnce(async () => {
      await saveAiSettings({ ...settings, enabled: false }, "synthetic-admin");
      await saveAiSettings(settings, "synthetic-admin");
      await db.exec("UPDATE ai_settings SET updated_at = '2026-12-15 04:00:00.123457+00' WHERE id = 1");
      return { ok: true, message: "synthetic success", latencyMs: 10 };
    });
    expect((await testAiConnection({}, "synthetic-admin")).ok).toBe(false);
    expect(await current()).toMatchObject({ enabled: true, last_test_ok: null });
  });

  it("persists matching legacy evidence without exposing its internal revision", async () => {
    await saveAiSettings(settings, "synthetic-admin");
    mocks.testConnection.mockResolvedValueOnce({ ok: true, message: "synthetic success", latencyMs: 10 });
    expect((await testAiConnection({}, "synthetic-admin")).ok).toBe(true);
    expect(await current()).toMatchObject({ last_test_ok: true });
    expect(await getAiSettings()).not.toHaveProperty("connectionRevision");
  });

  it("does not insert an enabled row with no key", async () => {
    await db.exec("DELETE FROM ai_settings");
    await expect(saveAiSettings(settings, "synthetic-admin")).rejects.toThrow("credential");
    expect(await current()).toBeUndefined();
  });
});
