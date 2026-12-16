import { describe, expect, it, vi } from "vitest";
import type { AiProviderConfig, AiProtocolType } from "../lib/ai-providers/types";

const key = "synthetic unrecognized credential";
vi.mock("../lib/secretbox", () => ({ decryptSecret: () => "synthetic unrecognized credential" }));
vi.mock("../lib/ai", () => ({ sanitizeForPrivacy: (text: string) => text }));

import { getProviderAdapter } from "../lib/ai-providers/adapters";

const protocols: Array<[AiProtocolType, string]> = [
  ["openai-compatible", "https://api.openai.com/v1"],
  ["openai-responses", "https://api.openai.com/v1"],
  ["anthropic-compatible", "https://api.anthropic.com"],
  ["google-gemini", "https://generativelanguage.googleapis.com"],
];

function config(protocolType: AiProtocolType, baseUrl: string): AiProviderConfig {
  return {
    id: "synthetic-provider", name: "Synthetic provider", protocolType, baseUrl,
    model: "synthetic-model", models: [], apiKeyEnc: "synthetic-ciphertext",
    timeoutMs: 1000, maxTokens: 256, temperature: 0.2, enabled: true,
    isDefault: false, priority: 1,
  };
}

describe("adapter diagnostics never truncate a credential echo into a visible fragment", () => {
  it.each(protocols)("drops full raw HTTP error before truncation: %s", async (protocol, baseUrl) => {
    const raw = "x".repeat(145) + " " + key;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: raw } }), { status: 401 }));
    const result = await getProviderAdapter(protocol).testConnection(config(protocol, baseUrl), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("synthetic un");
    expect(result.message).not.toContain("x".repeat(20));
  });

  it("drops normalized echoes in a transport exception before truncation", async () => {
    const fetchImpl = vi.fn(async () => { throw new Error("x".repeat(145) + " synthetic\\nunrecognized credential".replace("\\n", "\n")); });
    const result = await getProviderAdapter("openai-compatible").testConnection(config("openai-compatible", "https://api.openai.com/v1"), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("synthetic un");
    expect(result.message).not.toContain("x".repeat(20));
  });

  it("preserves safe provider diagnostics", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: "synthetic quota exhausted" } }), { status: 429 }));
    const result = await getProviderAdapter("openai-responses").testConnection(config("openai-responses", "https://api.openai.com/v1"), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("synthetic quota exhausted");
  });
});
