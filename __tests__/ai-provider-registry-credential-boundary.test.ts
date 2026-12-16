import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const mocks = vi.hoisted(() => ({ query: vi.fn(), recordAudit: vi.fn(), testConnection: vi.fn() }));
vi.mock("../lib/db", () => ({
  getPool: () => ({ query: mocks.query }),
  recordAudit: mocks.recordAudit,
  insertAuditRow: vi.fn(),
}));
vi.mock("../lib/secretbox", () => ({
  encryptSecret: (value: string) => "synthetic-encrypted:" + value,
  decryptSecret: (value: string) => value,
  maskKey: () => "masked",
}));

vi.mock("../lib/ai-providers/adapters", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/ai-providers/adapters")>(),
  getProviderAdapter: () => ({ testConnection: mocks.testConnection }),
}));

import { hasEnabledRegistryProviderKey, saveAiProvider, seedGeminiProviderIfMissing, testAiProviderConnection } from "../lib/ai-providers/registry";
import type { AiProviderInput } from "../lib/ai-providers/types";

describe("registry credentials cannot cross outbound endpoints (isolated PGlite)", () => {
  let db: PGlite;
  const base: AiProviderInput = {
    id: "synthetic-openai", name: "Synthetic provider", protocolType: "openai-compatible",
    baseUrl: "https://api.openai.com/v1", model: "synthetic-model",
  };
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE ai_providers (
      id text PRIMARY KEY, name text, protocol_type text, base_url text, api_endpoint text,
      model text, models text[], api_key_enc text, organization_id text, custom_headers jsonb,
      timeout_ms integer, max_tokens integer, temperature numeric, enabled boolean,
      is_default boolean, priority integer, task_models jsonb, updated_by text,
      updated_at timestamptz, last_test_at timestamptz, last_test_ok boolean,
      last_test_message text, last_test_latency integer
    )`);
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      const result = await db.query(sql, params);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    });
  }, 30000);
  beforeEach(async () => {
    await db.exec("DELETE FROM ai_providers");
    await db.query(
      "INSERT INTO ai_providers (id, protocol_type, base_url, api_key_enc, last_test_ok) VALUES ($1,$2,$3,$4,true)",
      [base.id, base.protocolType, base.baseUrl, "synthetic-old-ciphertext"],
    );
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => { await db?.close(); });

  it("does not report readiness for a stored unsupported protocol with a key", async () => {
    await db.query("UPDATE ai_providers SET enabled = TRUE, protocol_type = 'constructor' WHERE id = $1", [base.id]);
    expect(await hasEnabledRegistryProviderKey()).toBe(false);
  });

  it("reports readiness when at least one supported enabled provider has a key", async () => {
    await db.query("UPDATE ai_providers SET enabled = TRUE WHERE id = $1", [base.id]);
    await db.exec("INSERT INTO ai_providers (id, protocol_type, enabled, api_key_enc) VALUES ('synthetic-invalid', 'constructor', TRUE, 'synthetic-key')");
    expect(await hasEnabledRegistryProviderKey()).toBe(true);
    await db.query("UPDATE ai_providers SET enabled = FALSE WHERE id = $1", [base.id]);
    expect(await hasEnabledRegistryProviderKey()).toBe(false);
  });

  it("retains the credential on a model-only change", async () => {
    const saved = await saveAiProvider({ ...base, model: "another-model" }, "synthetic-admin");
    expect(saved.apiKeyEnc).toBe("synthetic-old-ciphertext");
    expect(saved.lastTestOk).toBeNull();
  });

  it.each([
    { baseUrl: "https://example.com/v1" },
    { apiEndpoint: "/different-endpoint" },
    { protocolType: "openai-responses" as const },
  ])("clears the previous credential on boundary change: %j", async (change) => {
    const saved = await saveAiProvider({ ...base, ...change }, "synthetic-admin");
    expect(saved.apiKeyEnc).toBeNull();
    expect(saved.lastTestOk).toBeNull();
  });

  it("accepts an explicit replacement credential for a changed boundary", async () => {
    const saved = await saveAiProvider({ ...base, baseUrl: "https://example.com/v1", apiKey: "synthetic-new-key" }, "synthetic-admin");
    expect(saved.apiKeyEnc).toBe("synthetic-encrypted:synthetic-new-key");
  });

  it("does not certify a connection after the provider was disabled during the test", async () => {
    await saveAiProvider({ ...base, enabled: true }, "synthetic-admin");
    mocks.testConnection.mockImplementationOnce(async () => {
      await saveAiProvider({ ...base, enabled: false }, "synthetic-admin");
      return { ok: true, message: "synthetic success", latencyMs: 10 };
    });
    const result = await testAiProviderConnection(base.id, undefined, "synthetic-admin");
    expect(result.ok).toBe(false);
    expect((await db.query("SELECT enabled, last_test_ok FROM ai_providers WHERE id = $1", [base.id])).rows)
      .toEqual([{ enabled: false, last_test_ok: null }]);
  });

  it("rejects stale evidence even when edited settings return to their original values", async () => {
    await saveAiProvider({ ...base, enabled: true }, "synthetic-admin");
    // Fixed timestamps guarantee distinct revisions without timing sleeps.
    await db.query("UPDATE ai_providers SET updated_at = '2026-12-15 04:00:00.123456+00' WHERE id = $1", [base.id]);
    mocks.testConnection.mockImplementationOnce(async () => {
      await saveAiProvider({ ...base, enabled: false }, "synthetic-admin");
      await saveAiProvider({ ...base, enabled: true }, "synthetic-admin");
      await db.query("UPDATE ai_providers SET updated_at = '2026-12-15 04:00:00.123457+00' WHERE id = $1", [base.id]);
      return { ok: true, message: "synthetic stale success", latencyMs: 10 };
    });
    const result = await testAiProviderConnection(base.id, undefined, "synthetic-admin");
    expect(result.ok).toBe(false);
    expect((await db.query("SELECT enabled, last_test_ok FROM ai_providers WHERE id = $1", [base.id])).rows)
      .toEqual([{ enabled: true, last_test_ok: null }]);
  });

  it("records the test when the enabled state and other settings remain unchanged", async () => {
    await saveAiProvider({ ...base, enabled: true }, "synthetic-admin");
    mocks.testConnection.mockResolvedValueOnce({ ok: true, message: "synthetic success", latencyMs: 10 });
    const result = await testAiProviderConnection(base.id, undefined, "synthetic-admin");
    expect(result.ok).toBe(true);
    expect((await db.query("SELECT enabled, last_test_ok FROM ai_providers WHERE id = $1", [base.id])).rows)
      .toEqual([{ enabled: true, last_test_ok: true }]);
  });

  it.each([
    ["google-gemini", "https://example.com", null],
    ["openai-compatible", "https://generativelanguage.googleapis.com", null],
    ["google-gemini", "https://generativelanguage.googleapis.com", "/custom"],
  ])("does not seed an environment key into a modified Gemini endpoint", async (protocol, url, endpoint) => {
    vi.stubEnv("GEMINI_API_KEY", "synthetic-env-key");
    await db.query("INSERT INTO ai_providers (id, protocol_type, base_url, api_endpoint) VALUES ('google-gemini',$1,$2,$3)", [protocol,url,endpoint]);
    await seedGeminiProviderIfMissing({ query: mocks.query });
    expect((await db.query("SELECT api_key_enc FROM ai_providers WHERE id = 'google-gemini'")).rows).toEqual([{ api_key_enc: null }]);
  });

  it("seeds an environment key for the canonical Gemini endpoint", async () => {
    vi.stubEnv("GEMINI_API_KEY", "synthetic-env-key");
    await db.exec("INSERT INTO ai_providers (id, protocol_type, base_url) VALUES ('google-gemini','google-gemini','https://generativelanguage.googleapis.com')");
    await seedGeminiProviderIfMissing({ query: mocks.query });
    expect((await db.query("SELECT api_key_enc FROM ai_providers WHERE id = 'google-gemini'")).rows).toEqual([{ api_key_enc: "synthetic-encrypted:synthetic-env-key" }]);
  });
});
