import { describe, expect, it } from "vitest";
import { OpenAiResponsesAdapter } from "../lib/ai-providers/adapters";
import { encryptSecret } from "../lib/secretbox";
import type { AiProviderConfig } from "../lib/ai-providers/types";

process.env.SESSION_SECRET = "response-model-proof-test-0123456789abcdef";
const syntheticKey = "sk-synthetic-model-proof-123456789";
function provider(): AiProviderConfig {
  return {
    id: "synthetic-openai", name: "OpenAI", protocolType: "openai-responses",
    baseUrl: "https://api.openai.com/v1", apiEndpoint: null, model: "gpt-4o-mini",
    models: ["gpt-4o-mini"], apiKeyEnc: encryptSecret(syntheticKey),
    organizationId: null, customHeaders: {}, timeoutMs: 30000, maxTokens: 256,
    temperature: 0.2, enabled: true, isDefault: true, priority: 1,
    taskModels: {}, lastTestAt: null, lastTestOk: null, lastTestMessage: null,
    lastTestLatency: null, updatedBy: null,
  };
}
function response(model: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify({
    status: "completed", model,
    output: [{type: "message", role: "assistant", status: "completed",
      content: [{type: "output_text", text: "READY"}]}],
  }), {status: 200, headers: {"Content-Type": "application/json"}})) as typeof fetch;
}

describe("OpenAI response model metadata before persisted connection proof", () => {
  it.each([syntheticKey, "sk-other-synthetic-key-123456789", "https://provider.invalid/secret",
    "gpt-4o-mini\nforged", "x".repeat(121), " ", 42, null])("rejects unsafe or absent metadata (%s)", async model => {
    const result = await new OpenAiResponsesAdapter().testConnection(provider(), response(model));
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(syntheticKey);
    expect(result.message).not.toContain("الاتصال ناجح");
  });
  it("rejects a returned model containing an opaque custom header credential", async () => {
    const opaque = "synthetic-header-value-987654";
    const result = await new OpenAiResponsesAdapter().testConnection(
      { ...provider(), customHeaders: { "X-Custom-Credential": opaque } },
      response("gpt-" + opaque),
    );
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain(opaque);
    expect(result.message).not.toContain("الاتصال ناجح");
  });
  const ambiguousHeaders: Record<string, string>[] = [
    { "content-type": "text/plain" },
    { "Content-Type": "application/json" },
    { "openai-organization": "synthetic-other-org" },
    { "X-Custom-Token": "synthetic-first", "x-custom-token": "synthetic-second" },
  ];
  it.each(ambiguousHeaders)("rejects ambiguous custom transport headers before fetch", async customHeaders => {
    let calls = 0;
    const transport = (async () => {
      calls++;
      return new Response("{}");
    }) as typeof fetch;
    const result = await new OpenAiResponsesAdapter().testConnection(
      { ...provider(), organizationId: "synthetic-configured-org", customHeaders },
      transport,
    );
    expect(result.ok).toBe(false);
    expect(calls).toBe(0);
    expect(result.message).not.toContain("synthetic-other-org");
  });
  it("accepts valid returned metadata with an unrelated custom header", async () => {
    const result = await new OpenAiResponsesAdapter().testConnection(
      { ...provider(), customHeaders: { "X-Custom-Credential": "synthetic-unrelated-credential" } },
      response("gpt-4o-mini-2024-07-18"),
    );
    expect(result.ok).toBe(true);
    expect(result.message).toContain("gpt-4o-mini-2024-07-18");
  });
  it.each(["gpt-4o-mini-2024-07-18", "ft:gpt-4o-mini:org::synthetic"])("preserves a valid returned model ID (%s)", async model => {
    const result = await new OpenAiResponsesAdapter().testConnection(provider(), response(model));
    expect(result.ok).toBe(true);
    expect(result.message).toContain(model);
  });
});
