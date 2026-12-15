import { beforeEach, describe, expect, it, vi } from "vitest";

const { query, getAdapter, chat, testConnection } = vi.hoisted(() => ({
  query: vi.fn(), getAdapter: vi.fn(), chat: vi.fn(), testConnection: vi.fn(),
}));
vi.mock("../lib/db", () => ({ getPool: () => ({ query }), recordAudit: vi.fn() }));
vi.mock("../lib/ai-providers/adapters", () => ({ getProviderAdapter: getAdapter }));

import { executeAiChatWithFallback, testAiProviderConnection } from "../lib/ai-providers/registry";

const invalid = {
  id: "synthetic-invalid", name: "Unknown protocol", protocol_type: "constructor",
  base_url: "https://example.com/v1", model: "synthetic-model",
  api_key_enc: "synthetic-ciphertext", enabled: true, is_default: true,
  priority: 1, last_test_ok: null,
};
const valid = {
  ...invalid, id: "synthetic-valid", name: "OpenAI", protocol_type: "openai-responses",
  base_url: "https://api.openai.com/v1", is_default: false, priority: 2,
};
const messages = [{ role: "user" as const, content: "synthetic prompt" }];

describe("stored unsupported provider protocols fail closed", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getAdapter.mockReturnValue({ chat, testConnection });
  });

  it("rejects an unsupported stored protocol before testing any credential", async () => {
    query.mockResolvedValue({ rows: [invalid] });
    const result = await testAiProviderConnection(invalid.id);
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(getAdapter).not.toHaveBeenCalled();
    expect(testConnection).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("skips an unsupported default provider and continues to a known provider", async () => {
    query.mockResolvedValue({ rows: [invalid, valid] });
    chat.mockResolvedValue({ ok: true, content: "synthetic answer", model: valid.model, latencyMs: 5 });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await executeAiChatWithFallback({ messages });
      expect(result).toMatchObject({ ok: true, providerId: valid.id, fallbackChainUsed: [valid.name] });
      expect(getAdapter).toHaveBeenCalledExactlyOnceWith("openai-responses");
      expect(chat).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith("[ai-providers] unsupported stored protocol");
    } finally {
      logged.mockRestore();
    }
  });
});
