import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("../lib/db", () => ({
  getPool: () => ({ query: mocks.query }),
  recordAudit: mocks.recordAudit,
  insertAuditRow: vi.fn(),
}));

import { saveAiProvider } from "../lib/ai-providers/registry";

describe("legacy default-provider credential isolation", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.recordAudit.mockResolvedValue(undefined);
  });

  it.each(["synthetic-selected-ciphertext", null])(
    "mirrors the selected registry credential (%s) rather than retaining the legacy key",
    async (selectedKey) => {
      const row = {
        id: "openai", name: "Synthetic OpenAI",
        protocol_type: "openai-compatible", base_url: "https://api.openai.com/v1",
        model: "synthetic-model", api_key_enc: selectedKey, enabled: true,
        is_default: true, last_test_ok: null,
      };
      mocks.query.mockImplementation(async (sql: string) => ({
        rows: sql.includes("RETURNING *") ? [row] : [], rowCount: 1,
      }));
      await saveAiProvider({
        id: "openai", name: "Synthetic OpenAI", protocolType: "openai-compatible",
        baseUrl: "https://api.openai.com/v1", model: "synthetic-model",
        isDefault: true,
      }, "synthetic-admin");
      const legacy = mocks.query.mock.calls.find(([sql]) =>
        typeof sql === "string" && sql.includes("UPDATE ai_settings"));
      expect(legacy).toBeDefined();
      expect(legacy![1]).toEqual([
        "openai", "https://api.openai.com/v1", "synthetic-model", selectedKey, true,
      ]);
      expect(legacy![0]).toMatch(/api_key_enc\s*=\s*\$4/);
      expect(legacy![0]).toMatch(/last_test_at\s*=\s*NULL/);
      expect(legacy![0]).toMatch(/last_test_ok\s*=\s*NULL/);
      expect(legacy![0]).toMatch(/last_test_message\s*=\s*NULL/);
      expect(JSON.stringify(mocks.recordAudit.mock.calls)).not.toContain("synthetic-selected-ciphertext");
    },
  );

  it.each([
    { protocolType: "openai-responses" as const },
    { protocolType: "anthropic-compatible" as const },
    { protocolType: "google-gemini" as const },
    { protocolType: "custom-http" as const },
    { apiEndpoint: "/private/completions" },
    { organizationId: "synthetic-org" },
    { customHeaders: { "X-Synthetic-Context": "synthetic-value" } },
  ])("does not mirror a credential across an unrepresentable legacy boundary: %j", async (change) => {
    const input = {
      id: "openai", name: "Synthetic provider", protocolType: "openai-compatible" as const,
      baseUrl: "https://example.com/v1", model: "synthetic-model", isDefault: true,
      ...change,
    };
    const selectedKey = "synthetic-selected-ciphertext";
    const row = { id: input.id, name: input.name, protocol_type: input.protocolType,
      base_url: input.baseUrl, model: input.model, api_key_enc: selectedKey,
      enabled: true, is_default: true, last_test_ok: null };
    mocks.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("RETURNING *") ? [row] : [], rowCount: 1,
    }));
    const saved = await saveAiProvider(input, "synthetic-admin");
    expect(saved.apiKeyEnc).toBe(selectedKey);
    const legacy = mocks.query.mock.calls.find(([sql]) =>
      typeof sql === "string" && sql.includes("UPDATE ai_settings"));
    expect(legacy?.[1]).toEqual([input.id, input.baseUrl, input.model, null, true]);
    expect(JSON.stringify(mocks.recordAudit.mock.calls)).not.toContain(selectedKey);
  });

  it("preserves a credential for an explicitly equivalent chat endpoint", async () => {
    const row = { id: "openai", protocol_type: "openai-compatible",
      api_key_enc: "synthetic-key", last_test_ok: null };
    mocks.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("RETURNING *") ? [row] : [], rowCount: 1,
    }));
    await saveAiProvider({
      id: "openai", name: "Synthetic provider", protocolType: "openai-compatible",
      baseUrl: "https://example.com/v1", model: "synthetic-model",
      apiEndpoint: "/chat/completions", isDefault: true,
    }, "synthetic-admin");
    const legacy = mocks.query.mock.calls.find(([sql]) =>
      typeof sql === "string" && sql.includes("UPDATE ai_settings"));
    expect(legacy?.[1]).toEqual(["openai", "https://example.com/v1", "synthetic-model", "synthetic-key", true]);
  });

});
