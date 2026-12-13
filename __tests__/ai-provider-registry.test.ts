import { beforeAll, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, maskKey } from "../lib/secretbox";
import {
  OpenAiCompatibleAdapter,
  OpenAiResponsesAdapter,
  AnthropicCompatibleAdapter,
  GoogleGeminiAdapter,
  getProviderAdapter,
} from "../lib/ai-providers/adapters";
import {
  validateProviderInput,
  toAiProviderView,
  executeAiChatWithFallback,
} from "../lib/ai-providers/registry";
import type {
  AiProviderConfig,
  AiProviderInput,
} from "../lib/ai-providers/types";

// سرّ اختبار طويل بما يكفي — التشفير يشتق مفتاحه منه lazily.
process.env.SESSION_SECRET = "test-session-secret-0123456789-0123456789-abcdef";

describe("AI Provider Adapters (هندسة المحولات)", () => {
  const mockFetch = (payload: unknown, status = 200) => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(payload), { status });
    }) as typeof fetch;
    return { impl, calls };
  };

  describe("OpenAiCompatibleAdapter (محول OpenAI المتوافق)", () => {
    const adapter = new OpenAiCompatibleAdapter();
    const config: AiProviderConfig = {
      id: "openai-test",
      name: "OpenAI Test",
      protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret("sk-proj-test1234567890"),
      model: "gpt-4o-mini",
      models: ["gpt-4o-mini", "gpt-4o"],
      taskModels: {},
      organizationId: null,
      customHeaders: { "X-Test-Header": "AqlanClinic" },
      timeoutMs: 15000,
      maxTokens: 1024,
      temperature: 0.2,
      enabled: true,
      priority: 1,
      isDefault: true,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it("يبني الطلب بـ Bearer Token والهيدرز المخصصة ويستخلص الناتج بنجاح", async () => {
      const { impl, calls } = mockFetch({
        model: config.model, choices: [{ finish_reason: "stop", message: { content: "مرحباً! كيف يمكنني مساعدتك اليوم؟" } }],
      });

      const res = await adapter.chat(
        {
          messages: [{ role: "user", content: "مرحبا" }],
          fetchImpl: impl,
        },
        config,
      );

      expect(res.ok).toBe(true);
      expect(res.content).toContain("مرحباً");
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("https://api.openai.com/v1/chat/completions");

      const headers = calls[0].init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer sk-proj-test1234567890");
      expect(headers["X-Test-Header"]).toBe("AqlanClinic");
      expect(headers["Content-Type"]).toBe("application/json");

      const body = JSON.parse(String(calls[0].init.body));
      expect(body.model).toBe("gpt-4o-mini");
      expect(body.messages[0].content).toBe("مرحبا");
      expect(body.store).toBe(false);
    });

    it("gives the official Groq GPT-OSS probe room for reasoning and still rejects empty output", async () => {
      const groq = { ...config, id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-20b" };
      const ok = mockFetch({ choices: [{ finish_reason: "stop", message: { content: "جاهز" } }] });
      expect((await adapter.testConnection(groq, ok.impl)).ok).toBe(true);
      expect(ok.calls[0].url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(JSON.parse(String(ok.calls[0].init.body)).max_tokens).toBe(512);
      const blank = mockFetch({ choices: [{ finish_reason: "length", message: { content: "" } }] });
      expect((await adapter.testConnection(groq, blank.impl)).ok).toBe(false);

      const other = mockFetch({ choices: [{ message: { content: "جاهز" } }] });
      expect((await adapter.testConnection({ ...groq, baseUrl: "https://api.deepseek.com/v1" }, other.impl)).ok).toBe(true);
      expect(JSON.parse(String(other.calls[0].init.body)).max_tokens).toBe(16);
    });

    it("masks compatibility-form identity keys at the provider boundary", async () => {
      const { impl, calls } = mockFetch({
        model: config.model, choices: [{ finish_reason: "stop", message: { content: "Synthetic result" } }],
      });
      const content = JSON.stringify({ "ｐａｔｉｅｎｔＩｄ": 42, "ｐａｔｉｅｎｔＮａｍｅ": "Synthetic Alias", angle: 42 });
      const res = await adapter.chat({ messages: [{ role: "user", content }], fetchImpl: impl }, config);
      expect(res.ok).toBe(true);
      const outbound = JSON.parse(JSON.parse(String(calls[0].init.body)).messages[0].content);
      expect(outbound["ｐａｔｉｅｎｔＩｄ"]).toBe("[معرف مريض محمي]");
      expect(outbound["ｐａｔｉｅｎｔＮａｍｅ"]).toBe("[اسم مريض محمي]");
      expect(outbound.angle).toBe(42);
    });

    it("requires READY and actual response model on the direct OpenAI connection probe", async () => {
      const good = mockFetch({ model: "gpt-4o-mini-2024-07-18", choices: [{ finish_reason: "stop", message: { content: "READY" } }] });
      const result = await adapter.testConnection(config, good.impl);
      expect(result.ok).toBe(true);
      expect(result.message).toContain("gpt-4o-mini-2024-07-18");
      expect(JSON.parse(String(good.calls[0].init.body)).messages).toEqual([{ role: "user", content: "Reply with READY only." }]);

      const wrong = mockFetch({ model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { content: "Not READY" } }] });
      expect((await adapter.testConnection(config, wrong.impl)).ok).toBe(false);
      const noModel = mockFetch({ choices: [{ finish_reason: "stop", message: { content: "READY" } }] });
      expect((await adapter.testConnection(config, noModel.impl)).ok).toBe(false);
      const blankModel = mockFetch({ model: "  ", choices: [{ finish_reason: "stop", message: { content: "READY" } }] });
      expect((await adapter.testConnection(config, blankModel.impl)).ok).toBe(false);
    });

    it("rejects different models on both direct OpenAI connection probes, but preserves compatible providers", async () => {
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...config, protocolType: "openai-responses" };
      for (const model of [config.model, `${config.model}-2024-07-18`, "gpt-4o", `${config.model}-other`]) {
        const expected = model === config.model || model === `${config.model}-2024-07-18`;
        const chat = { model, choices: [{ finish_reason: "stop", message: { content: "READY" } }] };
        const response = { model, status: "completed", output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "READY" }] }] };
        expect((await adapter.testConnection(config, mockFetch(chat).impl)).ok).toBe(expected);
        expect((await responses.testConnection(candidate, mockFetch(response).impl)).ok).toBe(expected);
        expect((await adapter.testConnection({ ...config, baseUrl: "https://api.example.test/v1" }, mockFetch(chat).impl)).ok).toBe(true);
        expect((await responses.testConnection({ ...candidate, baseUrl: "https://api.example.test/v1" }, mockFetch(response).impl)).ok).toBe(true);
      }
    });

    it("uses current token limits without sampling overrides for direct reasoning-model probes only", async () => {
      const ready = { model: "o3-mini-2025-01-31", choices: [{ finish_reason: "stop", message: { content: "READY" } }] };
      const direct = mockFetch(ready);
      expect((await adapter.testConnection({ ...config, model: "o3-mini" }, direct.impl)).ok).toBe(true);
      const body = JSON.parse(String(direct.calls[0].init.body));
      expect(body.max_completion_tokens).toBe(256);
      expect(body.store).toBe(false);
      expect(body).not.toHaveProperty("max_tokens");
      expect(body).not.toHaveProperty("temperature");
      const compatible = mockFetch(ready);
      expect((await adapter.testConnection({ ...config, baseUrl: "https://api.example.test/v1" }, compatible.impl)).ok).toBe(true);
      const other = JSON.parse(String(compatible.calls[0].init.body));
      expect(other.max_tokens).toBe(16);
      expect(other.temperature).toBe(0);
      expect(other).not.toHaveProperty("max_completion_tokens");
    });

    it("uses compatible parameters for ordinary direct OpenAI reasoning chats, without changing third-party requests", async () => {
      for (const model of ["o3-mini", "gpt-5-mini", "gpt-6-astra"]) {
        const direct = mockFetch({ model, choices: [{ finish_reason: "stop", message: { content: "Synthetic result" } }] });
        const result = await adapter.chat(
          { messages: [{ role: "user", content: "Synthetic case" }], maxTokens: 512, temperature: 0.4, fetchImpl: direct.impl },
          { ...config, model },
        );
        expect(result.ok).toBe(true);
        const body = JSON.parse(String(direct.calls[0].init.body));
        expect(body.max_completion_tokens).toBe(512);
        expect(body.store).toBe(false);
        expect(body).not.toHaveProperty("max_tokens");
        expect(body).not.toHaveProperty("temperature");
      }
      const standard = mockFetch({ model: config.model, choices: [{ finish_reason: "stop", message: { content: "Synthetic result" } }] });
      await adapter.chat({ messages: [{ role: "user", content: "Synthetic case" }], fetchImpl: standard.impl }, config);
      const body = JSON.parse(String(standard.calls[0].init.body));
      expect(body.max_completion_tokens).toBe(config.maxTokens);
      expect(body.temperature).toBe(config.temperature);
      expect(body).not.toHaveProperty("max_tokens");

      const thirdParty = mockFetch({ choices: [{ message: { content: "Synthetic result" } }] });
      await adapter.chat(
        { messages: [{ role: "user", content: "Synthetic case" }], maxTokens: 512, temperature: 0.4, fetchImpl: thirdParty.impl },
        { ...config, model: "gpt-6-astra", baseUrl: "https://api.example.test/v1" },
      );
      const compatible = JSON.parse(String(thirdParty.calls[0].init.body));
      expect(compatible.max_tokens).toBe(512);
      expect(compatible.temperature).toBe(0.4);
      expect(compatible).not.toHaveProperty("max_completion_tokens");
      expect(compatible).not.toHaveProperty("store");
    });

    it("fails closed for incomplete or unverified ordinary direct OpenAI clinical chats", async () => {
      const answer = { finish_reason: "stop", message: { content: "Synthetic clinical response" } };
      const model = "gpt-4o-mini-synthetic";
      for (const payload of [
        { model, choices: [{ ...answer, finish_reason: "length" }] },
        { model, choices: [{ ...answer, finish_reason: "content_filter" }] },
        { model, choices: [{ ...answer, finish_reason: "tool_calls" }] },
        { model, choices: [{ message: answer.message }] },
        { model, choices: [{ ...answer, message: { ...answer.message, refusal: "Synthetic refusal" } }] },
        { model, error: { message: "Synthetic upstream error" }, choices: [answer] },
        { choices: [answer] },
        { model: " ", choices: [answer] },
      ]) {
        const witness = mockFetch(payload);
        const result = await adapter.chat({ messages: [{ role: "user", content: "Synthetic case" }], fetchImpl: witness.impl }, config);
        expect(result.ok).toBe(false);
        expect(result.content).toBe("");
      }
      const good = mockFetch({ model, choices: [answer] });
      const result = await adapter.chat({ messages: [{ role: "user", content: "Synthetic case" }], fetchImpl: good.impl }, config);
      expect(result.ok).toBe(true);
      expect(result.model).toBe(model);
      expect(result.content).toBe(answer.message.content);
    });

    it("rejects unfinished, filtered, or refused direct OpenAI probes even with READY text", async () => {
      for (const finish_reason of ["length", "content_filter", "tool_calls", undefined]) {
        const witness = mockFetch({ model: "gpt-4o-mini", choices: [{ finish_reason, message: { content: "READY" } }] });
        expect((await adapter.testConnection(config, witness.impl)).ok).toBe(false);
      }
      const refused = mockFetch({ model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { content: "READY", refusal: "Synthetic refusal" } }] });
      expect((await adapter.testConnection(config, refused.impl)).ok).toBe(false);
      const complete = mockFetch({ model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { content: "READY", refusal: null } }] });
      expect((await adapter.testConnection(config, complete.impl)).ok).toBe(true);
    });

    it("does not accept contradictory tool calls as completed direct OpenAI text", async () => {
      const ready = { model: config.model, choices: [{ finish_reason: "stop", message: { content: "READY" } }] };
      for (const extra of [
        { tool_calls: [{ id: "synthetic", type: "function" }] },
        { tool_calls: { id: "synthetic" } },
        { function_call: { name: "synthetic", arguments: "{}" } },
      ]) {
        const witness = mockFetch({ ...ready, choices: [{ ...ready.choices[0], message: { ...ready.choices[0].message, ...extra } }] });
        expect((await adapter.testConnection(config, witness.impl)).ok).toBe(false);
        const chat = await adapter.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, config);
        expect(chat.ok).toBe(false);
        expect(chat.content).toBe("");
      }
      const good = mockFetch({ ...ready, choices: [{ ...ready.choices[0], message: { content: "READY", tool_calls: [], function_call: null } }] });
      expect((await adapter.testConnection(config, good.impl)).ok).toBe(true);
    });

    it("rejects contradictory or malformed direct OpenAI probe envelopes", async () => {
      const ready = { finish_reason: "stop", message: { content: "READY" } };
      for (const payload of [
        { model: "gpt-4o-mini", error: { message: "Synthetic upstream error" }, choices: [ready] },
        { model: "gpt-4o-mini", choices: { "0": ready } },
        { model: "gpt-4o-mini", choices: [ready, { finish_reason: "length", message: { content: "partial" } }] },
        { model: "gpt-4o-mini", choices: [] },
        { model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { content: ["READY"] } }] },
        { model: "gpt-4o-mini", choices: [{ finish_reason: "stop", message: { content: 42 } }] },
      ]) {
        const witness = mockFetch(payload);
        expect((await adapter.testConnection(config, witness.impl)).ok).toBe(false);
      }
      const good = mockFetch({ model: "gpt-4o-mini", choices: [ready] });
      expect((await adapter.testConnection(config, good.impl)).ok).toBe(true);
    });

    it("rejects contradictory direct OpenAI message roles and choice indices in probes and chats", async () => {
      const answer = { index: 0, finish_reason: "stop", message: { role: "assistant", content: "READY" } };
      for (const choice of [
        { ...answer, index: 1 },
        { ...answer, index: "0" },
        { ...answer, index: null },
        { ...answer, message: { ...answer.message, role: "user" } },
        { ...answer, message: { ...answer.message, role: "tool" } },
        { ...answer, message: { ...answer.message, role: null } },
      ]) {
        const witness = mockFetch({ model: config.model, choices: [choice] });
        expect((await adapter.testConnection(config, witness.impl)).ok).toBe(false);
        const chat = await adapter.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, config);
        expect(chat.ok).toBe(false);
        expect(chat.content).toBe("");
      }
      const valid = mockFetch({ model: config.model, choices: [answer] });
      expect((await adapter.testConnection(config, valid.impl)).ok).toBe(true);
    });

    it("rejects noncanonical official Chat Completions endpoints for probes and chats without fetch", async () => {
      for (const override of [
        { apiEndpoint: "/chat/completions?synthetic=1" },
        { apiEndpoint: "/chat/completions?" },
        { apiEndpoint: "/chat/completions#synthetic" },
        { apiEndpoint: "/responses" },
        { baseUrl: "https://api.openai.com:8443/v1" },
      ]) {
        const witness = mockFetch({ model: config.model, choices: [{ finish_reason: "stop", message: { content: "READY" } }] });
        const candidate = { ...config, ...override };
        expect((await adapter.testConnection(candidate, witness.impl)).ok).toBe(false);
        expect((await adapter.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, candidate)).ok).toBe(false);
        expect(witness.calls).toHaveLength(0);
      }
    });

    it("rejects contradictory completed Responses envelopes in probes and ordinary chats", async () => {
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...config, protocolType: "openai-responses" };
      const payload = { status: "completed", model: config.model, output: [
        { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "READY" }] },
      ] };
      for (const invalid of [
        { ...payload, incomplete_details: { reason: "max_output_tokens" } },
        { ...payload, incomplete_details: {} },
        { ...payload, error: false },
      ]) {
        const witness = mockFetch(invalid);
        expect((await responses.testConnection(candidate, witness.impl)).ok).toBe(false);
        const result = await responses.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, candidate);
        expect(result.ok).toBe(false);
        expect(result.content).toBe("");
      }
      const good = mockFetch({ ...payload, incomplete_details: null, error: null });
      expect((await responses.testConnection(candidate, good.impl)).ok).toBe(true);
    });

    it("rejects unexpected direct Responses output items without rejecting reasoning or compatible providers", async () => {
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...config, protocolType: "openai-responses" };
      const ready = { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "READY" }] };
      const payload = { status: "completed", model: config.model, output: [ready] };
      const functionCall = { type: "function_call", status: "completed", name: "synthetic", arguments: "{}" };
      for (const extra of [functionCall, { type: "web_search_call", status: "completed" }, { type: "message", role: "user" }, null]) {
        const witness = mockFetch({ ...payload, output: [ready, extra] });
        expect((await responses.testConnection(candidate, witness.impl)).ok).toBe(false);
        const result = await responses.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, candidate);
        expect(result.ok).toBe(false);
        expect(result.content).toBe("");
      }
      const reasoning = mockFetch({ ...payload, output: [{ type: "reasoning", summary: [] }, ready] });
      expect((await responses.testConnection(candidate, reasoning.impl)).ok).toBe(true);
      const compatible = mockFetch({ ...payload, output: [ready, functionCall] });
      expect((await responses.testConnection({ ...candidate, baseUrl: "https://example.com/v1" }, compatible.impl)).ok).toBe(true);
    });

    it("does not conceal malformed direct Responses content behind valid READY text", async () => {
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...config, protocolType: "openai-responses" };
      const ready = { type: "output_text", text: "READY" };
      const message = { type: "message", role: "assistant", status: "completed", content: [ready] };
      const payload = { status: "completed", model: config.model, output: [message] };
      for (const extra of [null, { type: "output_text", text: 42 }, { type: "unknown", text: "ignored" }]) {
        const witness = mockFetch({ ...payload, output: [{ ...message, content: [ready, extra] }] });
        expect((await responses.testConnection(candidate, witness.impl)).ok).toBe(false);
        expect((await responses.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, candidate)).ok).toBe(false);
      }
      for (const content of [[], null, { type: "output_text", text: "ignored" }]) {
        const witness = mockFetch({ ...payload, output: [message, { ...message, content }] });
        expect((await responses.testConnection(candidate, witness.impl)).ok).toBe(false);
      }
      const valid = mockFetch({ ...payload, output: [{ ...message, content: [{ ...ready, annotations: [] }] }] });
      expect((await responses.testConnection(candidate, valid.impl)).ok).toBe(true);
    });

    it("rejects noncanonical official Responses endpoints but accepts its canonical path", async () => {
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...config, protocolType: "openai-responses" };
      const payload = { status: "completed", model: config.model, output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "READY" }] }] };
      for (const apiEndpoint of ["/responses?synthetic=1", "/responses?", "/responses#synthetic", "/chat/completions"]) {
        const witness = mockFetch(payload);
        const invalid = { ...candidate, apiEndpoint };
        expect((await responses.testConnection(invalid, witness.impl)).ok).toBe(false);
        expect((await responses.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: witness.impl }, invalid)).ok).toBe(false);
        expect(witness.calls).toHaveLength(0);
      }
      const witness = mockFetch(payload);
      expect((await responses.testConnection(candidate, witness.impl)).ok).toBe(true);
      expect(witness.calls[0].url).toBe("https://api.openai.com/v1/responses");
    });

    it("rejects absolute DNS alias of the official host for both OpenAI protocols", async () => {
      const absolute = { ...config, baseUrl: "https://api.openai.com./v1" };
      const chatWitness = mockFetch({ choices: [{ message: { content: "Synthetic" } }] });
      const chatProbe = await adapter.testConnection(absolute, chatWitness.impl);
      expect(chatProbe.ok).toBe(false);
      expect(chatProbe.message).toContain("مسار البروتوكول");
      expect((await adapter.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: chatWitness.impl }, absolute)).ok).toBe(false);
      expect(chatWitness.calls).toHaveLength(0);
      const responses = new OpenAiResponsesAdapter();
      const candidate: AiProviderConfig = { ...absolute, protocolType: "openai-responses" };
      const responseWitness = mockFetch({ status: "completed", model: config.model, output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "READY" }] }] });
      const responseProbe = await responses.testConnection(candidate, responseWitness.impl);
      expect(responseProbe.ok).toBe(false);
      expect(responseProbe.message).toContain("مسار البروتوكول");
      expect((await responses.chat({ messages: [{ role: "user", content: "Synthetic" }], fetchImpl: responseWitness.impl }, candidate)).ok).toBe(false);
      expect(responseWitness.calls).toHaveLength(0);
    });

    it("does not present a compatible host as a verified direct OpenAI connection", async () => {
      const { impl } = mockFetch({ choices: [{ message: { content: "Synthetic" } }] });
      const result = await adapter.testConnection({ ...config, baseUrl: "https://api.openai.com.example.test/v1" }, impl);
      expect(result.ok).toBe(true);
      expect(result.message).toContain("ليس إثباتًا");
    });

    it("keeps OpenAI-specific storage controls out of third-party compatible requests", async () => {
      const { impl, calls } = mockFetch({
        choices: [{ message: { content: "Synthetic" } }],
      });
      const res = await adapter.chat(
        { messages: [{ role: "user", content: "Synthetic probe" }], fetchImpl: impl },
        { ...config, baseUrl: "https://api.openai.com.example.test/v1" },
      );
      expect(res.ok).toBe(true);
      expect(calls).toHaveLength(1);
      expect(JSON.parse(String(calls[0].init.body))).not.toHaveProperty("store");
    });

    it("يتعامل مع أخطاء الاستجابة من المزود بشكل آمن ولا يرمي استثناء", async () => {
      const { impl } = mockFetch({ error: { message: "Quota exceeded" } }, 429);
      const res = await adapter.chat(
        { messages: [{ role: "user", content: "مرحبا" }], fetchImpl: impl },
        config,
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Quota exceeded");
    });
  });

  describe("AnthropicCompatibleAdapter (محول أنثروبيك المتوافق)", () => {
    const adapter = new AnthropicCompatibleAdapter();
    const config: AiProviderConfig = {
      id: "claude-test",
      name: "Anthropic Claude",
      protocolType: "anthropic-compatible",
      baseUrl: "https://api.anthropic.com",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret("sk-ant-api03-test12345678"),
      model: "claude-3-5-sonnet-20241022",
      models: ["claude-3-5-sonnet-20241022"],
      taskModels: {},
      organizationId: null,
      customHeaders: {},
      timeoutMs: 20000,
      maxTokens: 1024,
      temperature: 0.3,
      enabled: true,
      priority: 2,
      isDefault: false,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it("يبني الطلب بهيدر x-api-key ويفصل رسالة النظام system عن بقية الرسائل", async () => {
      const { impl, calls } = mockFetch({
        content: [{ type: "text", text: "أهلاً بك في عيادة الدكتور عقلان" }],
      });

      const res = await adapter.chat(
        {
          messages: [
            { role: "system", content: "أنت مساعد المركز" },
            { role: "user", content: "ما هي مواعيد العمل؟" },
          ],
          fetchImpl: impl,
        },
        config,
      );

      expect(res.ok).toBe(true);
      expect(res.content).toContain("عقلان");
      expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");

      const headers = calls[0].init.headers as Record<string, string>;
      expect(headers["x-api-key"]).toBe("sk-ant-api03-test12345678");
      expect(headers["anthropic-version"]).toBe("2023-06-01");

      const body = JSON.parse(String(calls[0].init.body));
      expect(body.system).toBe("أنت مساعد المركز");
      expect(body.messages).toHaveLength(1);
      expect(body.messages[0].role).toBe("user");
    });
  });

  describe("GoogleGeminiAdapter (محول جوجل جيميناي)", () => {
    const adapter = new GoogleGeminiAdapter();
    const config: AiProviderConfig = {
      id: "gemini-test",
      name: "Google Gemini",
      protocolType: "google-gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret("AIzaSyTestKey1234567890"),
      model: "gemini-2.0-flash",
      models: ["gemini-2.0-flash"],
      taskModels: {},
      organizationId: null,
      customHeaders: {},
      timeoutMs: 15000,
      maxTokens: 1024,
      temperature: 0.2,
      enabled: true,
      priority: 3,
      isDefault: false,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it("يرسل المفتاح كمعامل استعلام ويحول بنية الرسائل إلى contents بنجاح", async () => {
      const { impl, calls } = mockFetch({
        candidates: [
          {
            content: {
              parts: [{ text: "استجابة جيميناي السريعة للعيادة" }],
            },
          },
        ],
      });

      const res = await adapter.chat(
        {
          messages: [{ role: "user", content: "فحص" }],
          fetchImpl: impl,
        },
        config,
      );

      expect(res.ok).toBe(true);
      expect(res.content).toContain("جيميناي");
      expect(calls[0].url).toContain("key=AIzaSyTestKey1234567890");
      expect(calls[0].url).toContain(":generateContent");
    });
  });

  it("getProviderAdapter يرجع المحول المطابق للبروتوكول", () => {
    expect(getProviderAdapter("openai-compatible")).toBeInstanceOf(OpenAiCompatibleAdapter);
    expect(getProviderAdapter("openai-responses")).toBeInstanceOf(OpenAiResponsesAdapter);
    expect(getProviderAdapter("anthropic-compatible")).toBeInstanceOf(AnthropicCompatibleAdapter);
    expect(getProviderAdapter("google-gemini")).toBeInstanceOf(GoogleGeminiAdapter);
    expect(getProviderAdapter("custom-http")).toBeInstanceOf(OpenAiCompatibleAdapter);
  });
});

describe("الأمان والتشفير وإخفاء المفاتيح (Security & Masking)", () => {
  it("toAiProviderView يحذف المفتاح المشفر نهائياً ويعيد فقط النسخة المقنعة", () => {
    const rawKey = "sk-live-super-secret-key-1234567890";
    const config: AiProviderConfig = {
      id: "prov-secret",
      name: "Secret Provider",
      protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret(rawKey),
      model: "gpt-4o",
      models: ["gpt-4o"],
      taskModels: {},
      organizationId: null,
      customHeaders: {},
      timeoutMs: 10000,
      maxTokens: 500,
      temperature: 0.1,
      enabled: true,
      priority: 1,
      isDefault: true,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const view = toAiProviderView(config);

    // التحقق الصارم من عدم تسريب المفتاح
    expect((view as unknown as Record<string, unknown>).apiKeyEnc).toBeUndefined();
    expect(view.hasKey).toBe(true);
    expect(view.keyMasked).not.toBe(rawKey);
    expect(view.keyMasked).toContain("••••");
    expect(view.keyMasked.startsWith("sk-l")).toBe(true);
    expect(view.keyMasked.endsWith("7890")).toBe(true);
  });

  it("فك تشفير المفتاح يعيد القيمة الأصلية بدقة تامة", () => {
    const key = "custom-glm-apikey-very-long-987654321";
    const enc = encryptSecret(key);
    expect(decryptSecret(enc)).toBe(key);
    expect(maskKey(key)).toContain("••••");
  });
});

describe("التحقق من صحة مدخلات المزود (Provider Input Validation)", () => {
  const validInput: AiProviderInput = {
    id: "deepseek-chat",
    name: "DeepSeek Chat",
    protocolType: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    timeoutMs: 15000,
    maxTokens: 1024,
    temperature: 0.2,
    enabled: true,
    isDefault: false,
  };

  it("يقبل إعدادات صحيحة ومكتملة", () => {
    expect(validateProviderInput(validInput)).toBeNull();
  });

  it("rejects mismatched official OpenAI endpoint configurations before saving", () => {
    for (const protocolType of ["openai-compatible", "openai-responses", "custom-http"] as const) {
      const apiEndpoint = protocolType === "openai-responses" ? "/responses" : "/chat/completions";
      const input = { ...validInput, protocolType, baseUrl: "https://api.openai.com/v1" };
      expect(validateProviderInput(input)).toBeNull();
      expect(validateProviderInput({ ...input, baseUrl: "https://api.openai.com", apiEndpoint: `/v1${apiEndpoint}` })).toBeNull();
      for (const invalid of ["/wrong", `${apiEndpoint}?extra=1`, `${apiEndpoint}#fragment`]) {
        expect(validateProviderInput({ ...input, apiEndpoint: invalid })).not.toBeNull();
      }
      expect(validateProviderInput({ ...input, baseUrl: "https://api.openai.com" })).not.toBeNull();
      expect(validateProviderInput({ ...input, baseUrl: "https://api.deepseek.com/v1", apiEndpoint: "/custom" })).toBeNull();
    }
  });

  it("rejects malformed custom header JSON at settings validation", () => {
    for (const invalid of [false, 0, "", ["value"], { "X-Test": 12 }, { "X-Test": null }]) {
      expect(validateProviderInput({ ...validInput, customHeaders: invalid as never })).not.toBeNull();
    }
    expect(validateProviderInput({ ...validInput, customHeaders: { "X-Test": "12" } })).toBeNull();
  });

  it("rejects adapter-owned custom headers at settings validation", () => {
    const cases = [
      ["openai-compatible", "https://api.openai.com/v1", "oPeNaI-OrGaNiZaTiOn"],
      ["openai-responses", "https://api.openai.com/v1", "content-type"],
      ["anthropic-compatible", "https://api.anthropic.com", "X-Api-Key"],
      ["anthropic-compatible", "https://api.anthropic.com", "Anthropic-Version"],
      ["google-gemini", "https://generativelanguage.googleapis.com", "x-goog-api-key"],
      ["custom-http", "https://api.deepseek.com/v1", "Content-Type"],
    ] as const;
    for (const [protocolType, baseUrl, header] of cases) {
      expect(validateProviderInput({ ...validInput, protocolType, baseUrl,
        customHeaders: { [header]: "synthetic-override" } })).toContain("تتعارض");
      expect(validateProviderInput({ ...validInput, protocolType, baseUrl,
        customHeaders: { "X-Test-Header": "synthetic" } })).toBeNull();
    }
  });

  it("يرفض مزوداً بدون اسم أو بمعرف غير صالح", () => {
    expect(validateProviderInput({ ...validInput, name: "  " })).not.toBeNull();
    expect(validateProviderInput({ ...validInput, id: "invalid id with spaces!" })).not.toBeNull();
  });

  it("يرفض بروتوكولاً غير معروف أو عنوان URL غير سليم", () => {
    expect(validateProviderInput({ ...validInput, protocolType: "unknown-proto" as never })).not.toBeNull();
    expect(validateProviderInput({ ...validInput, baseUrl: "not-a-valid-url" })).not.toBeNull();
    expect(validateProviderInput({ ...validInput, baseUrl: "ftp://api.example.com" })).not.toBeNull();
  });

  it("rejects nonnumeric, nonfinite and fractional integer provider settings before saving", () => {
    for (const field of ["timeoutMs", "maxTokens", "temperature"] as const) {
      for (const value of [null, NaN, Infinity, -Infinity, "1", true]) {
        expect(validateProviderInput({ ...validInput, [field]: value } as AiProviderInput)).not.toBeNull();
      }
    }
    expect(validateProviderInput({ ...validInput, timeoutMs: 15000.5 })).not.toBeNull();
    expect(validateProviderInput({ ...validInput, maxTokens: 1024.5 })).not.toBeNull();
    expect(validateProviderInput({ ...validInput, timeoutMs: 1000, maxTokens: 1, temperature: 0 })).toBeNull();
    expect(validateProviderInput({ ...validInput, timeoutMs: 120000, maxTokens: 128000, temperature: 2 })).toBeNull();
    expect(validateProviderInput({ ...validInput, temperature: 0.25 })).toBeNull();
  });

  it("يرفض القيم الرقمية غير المنطقية للـ timeout أو maxTokens أو temperature", () => {
    expect(validateProviderInput({ ...validInput, timeoutMs: 500 })).not.toBeNull(); // أقل من 1000
    expect(validateProviderInput({ ...validInput, temperature: 2.5 })).not.toBeNull(); // أكبر من 2
    expect(validateProviderInput({ ...validInput, maxTokens: 0 })).not.toBeNull();
  });
});

describe("سلسلة التراجع التلقائي (Automatic Fallback Chain)", () => {
  it("عندما يفشل المزود الأول، ينتقل النظام تلقائياً للمزود الثاني ويسجل مسار التراجع", async () => {
    let callCount = 0;
    const mockFetchSequence = (async (url: string | URL) => {
      callCount++;
      const urlStr = String(url);
      if (urlStr.includes("api.provider-one.test")) {
        // المزود الأول يفشل بنفاد الرصيد 429
        return new Response(JSON.stringify({ error: { message: "Insufficient balance" } }), { status: 429 });
      }
      if (urlStr.includes("api.provider-two.test")) {
        // المزود الثاني ينجح في الإجابة
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "إجابة ناجحة من المزود الاحتياطي الثاني" } }],
          }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const provider1: AiProviderConfig = {
      id: "p1",
      name: "Primary Provider",
      protocolType: "openai-compatible",
      baseUrl: "https://api.provider-one.test/v1",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret("sk-key-p1"),
      model: "model-1",
      models: ["model-1"],
      taskModels: {},
      organizationId: null,
      customHeaders: {},
      timeoutMs: 5000,
      maxTokens: 500,
      temperature: 0.2,
      enabled: true,
      priority: 1,
      isDefault: true,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const provider2: AiProviderConfig = {
      id: "p2",
      name: "Secondary Provider",
      protocolType: "openai-compatible",
      baseUrl: "https://api.provider-two.test/v1",
      apiEndpoint: null,
      apiKeyEnc: encryptSecret("sk-key-p2"),
      model: "model-2",
      models: ["model-2"],
      taskModels: {},
      organizationId: null,
      customHeaders: {},
      timeoutMs: 5000,
      maxTokens: 500,
      temperature: 0.2,
      enabled: true,
      priority: 2,
      isDefault: false,
      lastTestAt: null,
      lastTestOk: null,
      lastTestMessage: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    // نختبر تنفيذ المحولات في السلسلة
    const adapter = getProviderAdapter("openai-compatible");
    
    // محاولة المزود الأول
    const res1 = await adapter.chat(
      { messages: [{ role: "user", content: "فحص" }], fetchImpl: mockFetchSequence },
      provider1,
    );
    expect(res1.ok).toBe(false);

    // التحول التلقائي للمزود الثاني
    const res2 = await adapter.chat(
      { messages: [{ role: "user", content: "فحص" }], fetchImpl: mockFetchSequence },
      provider2,
    );
    expect(res2.ok).toBe(true);
    expect(res2.content).toContain("المزود الاحتياطي الثاني");
    expect(callCount).toBe(2);
  });

  it("(P2-FIX-3) عند فشل جميع المزودات السحابية ⇒ ok:false — لا محرك داخلي بسياق admin مصطنع", async () => {
    // جميع استدعاءات الشبكة تفشل
    const alwaysFailFetch = (async () => {
      throw new Error("Network unreachable / No Internet");
    }) as typeof fetch;

    // استدعاء executeAiChatWithFallback بدون مزودي شبكة متاحين
    const result = await executeAiChatWithFallback(
      {
        messages: [{ role: "user", content: "كم عدد المرضى في العيادة؟" }],
      },
      alwaysFailFetch,
    );

    // (P2-FIX-3) السلوك الآمن: نفاد المزودين الخارجيين ⇒ ok:false لا ok:true،
    // ولا استدعاء لمحرك أسنان قديم بسياق { userRole:"admin",
    // canViewAllPatients:true, canViewFinancials:true } المصطنع:
    expect(result.ok).toBe(false);
    expect(result.content).toBe("");
    expect(result.providerName).toBe("none");
    // لا يُسمى المحرك الداخلي إطلاقاً من السلسلة:
    expect(result.fallbackChainUsed ?? []).not.toContain("Aqlan Internal Clinical Engine");
  });
});
