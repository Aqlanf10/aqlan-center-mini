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

  it.each(protocols)("drops whitespace-split HTTP credential echoes before truncation: %s", async (protocol, baseUrl) => {
    const split = key.slice(0, 12) + "\n" + key.slice(12);
    const raw = "x".repeat(145) + " " + split;
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: raw } }), { status: 401 }));
    const result = await getProviderAdapter(protocol).testConnection(config(protocol, baseUrl), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("synthetic un");
    expect(result.message).not.toContain("x".repeat(20));
  });

  it.each(protocols)("drops diagnostic URLs carrying a retired credential: %s", async (protocol, baseUrl) => {
    const raw = "request failed at https://example.test/v1?mode=probe&key=retired-synthetic-value";
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: raw } }), { status: 401 }));
    const result = await getProviderAdapter(protocol).testConnection(config(protocol, baseUrl), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("retired-synthetic-value");
    expect(result.message).not.toContain("example.test");
  });

  it("keeps a noncredential query in a bounded diagnostic", async () => {
    const raw = "request failed at https://example.test/v1?mode=probe";
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: raw } }), { status: 429 }));
    const result = await getProviderAdapter("openai-responses").testConnection(config("openai-responses", "https://api.openai.com/v1"), fetchImpl);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("mode=probe");
  });

  it("preserves safe provider diagnostics", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: "synthetic quota exhausted" } }), { status: 429 }));
    const result = await getProviderAdapter("openai-responses").testConnection(config("openai-responses", "https://api.openai.com/v1"), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("synthetic quota exhausted");
  });
});

describe("successful provider payloads cannot echo a credential", () => {
  function payload(protocol: AiProtocolType, content: string, model: string) {
    if (protocol === "openai-responses") return {
      status: "completed", model, output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: content }] }],
    };
    if (protocol === "anthropic-compatible") return { content: [{ text: content }] };
    if (protocol === "google-gemini") return { candidates: [{ content: { parts: [{ text: content }] } }] };
    return { model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] };
  }

  it.each(protocols)("rejects a credential echoed in successful chat text: %s", async (protocol, baseUrl) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload(protocol, "echo " + key, "synthetic-model")), { status: 200 }));
    const result = await getProviderAdapter(protocol).chat({ messages: [{ role: "user", content: "synthetic" }], fetchImpl }, config(protocol, baseUrl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.content).toBe("");
    expect(JSON.stringify(result)).not.toContain(key);
  });

  it.each(protocols)("rejects a credential split by whitespace in successful text: %s", async (protocol, baseUrl) => {
    const split = key.slice(0, 12) + "\n" + key.slice(12);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload(protocol, "echo " + split, "synthetic-model")), { status: 200 }));
    const result = await getProviderAdapter(protocol).chat({ messages: [{ role: "user", content: "synthetic" }], fetchImpl }, config(protocol, baseUrl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.content).toBe("");
  });

  it("rejects an echoed credential split across Responses output parts", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      status: "completed", model: "synthetic-model",
      output: [{ type: "message", role: "assistant", status: "completed", content: [
        { type: "output_text", text: key.slice(0, 12) },
        { type: "output_text", text: key.slice(12) },
      ] }],
    }), { status: 200 }));
    const result = await getProviderAdapter("openai-responses").chat({ messages: [{ role: "user", content: "synthetic" }], fetchImpl }, config("openai-responses", "https://api.openai.com/v1"));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.content).toBe("");
  });

  it.each(protocols.slice(0, 2))("rejects an echoed credential as OpenAI response model: %s", async (protocol, baseUrl) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload(protocol, "READY", key)), { status: 200 }));
    const result = await getProviderAdapter(protocol).testConnection(config(protocol, baseUrl), fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(key);
  });

  it.each(protocols)("preserves normal successful responses: %s", async (protocol, baseUrl) => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload(protocol, "READY", "synthetic-model")), { status: 200 }));
    const result = await getProviderAdapter(protocol).chat({ messages: [{ role: "user", content: "synthetic" }], fetchImpl }, config(protocol, baseUrl));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.content).toBe("READY");
  });
});
