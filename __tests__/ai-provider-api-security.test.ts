import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.SESSION_SECRET = "test-session-secret-0123456789-0123456789-abcdef";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  listProviders: vi.fn(),
  saveProvider: vi.fn(),
  deleteProvider: vi.fn(),
  reorderProviders: vi.fn(),
  testProviderConnection: vi.fn(),
  quota: vi.fn(),
  getProviderById: vi.fn(),
}));

// Route unit tests use an explicit successful synthetic quota; outage behavior is
// covered by ai-provider-connection-rate-limit and ai-probe-strict-quota-storage.
vi.mock("@/lib/security-rate-limit", () => ({
  consumeSecurityLimit: mocks.quota,
}));

vi.mock("@/lib/session", () => ({
  requireSession: mocks.session,
}));

vi.mock("@/lib/ai-providers/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai-providers/registry")>();
  return {
    ...actual,
    listAiProviders: mocks.listProviders,
    saveAiProvider: mocks.saveProvider,
    deleteAiProvider: mocks.deleteProvider,
    reorderAiProviders: mocks.reorderProviders,
    testAiProviderConnection: mocks.testProviderConnection,
    getAiProvider: mocks.getProviderById,
    getAiProviderById: mocks.getProviderById,
  };
});

import { GET as getProviders, POST as createProvider } from "../app/api/settings/ai/providers/route";
import { PUT as updateProvider, DELETE as removeProvider } from "../app/api/settings/ai/providers/[id]/route";
import { POST as reorderProviders } from "../app/api/settings/ai/providers/reorder/route";
import { POST as testProvider } from "../app/api/settings/ai/providers/[id]/test/route";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.quota.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  // الوضع الافتراضي: جلسة مستخدم غير مدير (استقبال/طبيب)
  mocks.session.mockResolvedValue({
    userId: 10,
    username: "doctor_user",
    role: "doctor",
  });
});

describe("حماية أمن المسارات (RBAC & Route Security)", () => {
  it("يرفض قراءة المزودات لغير المدير (Non-Admin Blocked)", async () => {
    const res = await getProviders();
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.message).toContain("للمدير وحده");
    expect(mocks.listProviders).not.toHaveBeenCalled();
  });

  it("يرفض إضافة مزود لغير المدير", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers", {
      method: "POST",
      body: JSON.stringify({ name: "Hacker AI" }),
    });
    const res = await createProvider(req);
    expect(res.status).toBe(403);
    expect(mocks.saveProvider).not.toHaveBeenCalled();
  });

  it("يرفض تعديل مزود لغير المدير", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers/openai", {
      method: "PUT",
      body: JSON.stringify({ name: "Updated AI" }),
    });
    const res = await updateProvider(req, { params: Promise.resolve({ id: "openai" }) });
    expect(res.status).toBe(403);
    expect(mocks.saveProvider).not.toHaveBeenCalled();
  });

  it("يرفض حذف مزود لغير المدير", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers/openai", {
      method: "DELETE",
    });
    const res = await removeProvider(req, { params: Promise.resolve({ id: "openai" }) });
    expect(res.status).toBe(403);
    expect(mocks.deleteProvider).not.toHaveBeenCalled();
  });

  it("يرفض إعادة ترتيب الأولويات لغير المدير", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers/reorder", {
      method: "POST",
      body: JSON.stringify({ orderedIds: ["openai", "glm"] }),
    });
    const res = await reorderProviders(req);
    expect(res.status).toBe(403);
    expect(mocks.reorderProviders).not.toHaveBeenCalled();
  });

  it("يرفض اختبار اتصال المزود لغير المدير", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST",
      body: JSON.stringify({}),
    });
    const res = await testProvider(req, { params: Promise.resolve({ id: "openai" }) });
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.testProviderConnection).not.toHaveBeenCalled();
  });
});

describe("عمليات المدير المشروعة وعدم تسريب المفاتيح (Admin Operations & Key Protection)", () => {
  beforeEach(() => {
    // جلسة مدير نظام معتمد
    mocks.session.mockResolvedValue({
      userId: 1,
      username: "admin",
      role: "admin",
    });
  });

  it("يسمح للمدير بقراءة المزودات ولا يعيد أي مفتاح صريح أو مشفر", async () => {
    mocks.listProviders.mockResolvedValue([
      {
        id: "prov-1",
        name: "Clinic OpenAI",
        protocolType: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        models: ["gpt-4o-mini"],
        apiKeyEnc: "ciphertext.iv.tag",
        timeoutMs: 15000,
        maxTokens: 1024,
        temperature: 0.2,
        enabled: true,
        isDefault: true,
        priority: 1,
      },
    ]);

    const res = await getProviders();
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.providers).toHaveLength(1);

    const p = body.providers[0];
    // تحقق صارم: لا يوجد حقل apiKeyEnc ولا المفتاح الصريح
    expect(p.apiKeyEnc).toBeUndefined();
    expect(p.apiKey).toBeUndefined();
    expect(p.hasKey).toBe(true);
    expect(p.keyMasked).toContain("••••");
  });

  it("يسمح للمدير بإنشاء مزود جديد بنجاح", async () => {
    mocks.saveProvider.mockResolvedValue({
      id: "groq-fast",
      name: "Groq Fast",
      protocolType: "openai-compatible",
      baseUrl: "https://api.groq.com/openai/v1",
      model: "llama-3.3-70b-versatile",
      models: ["llama-3.3-70b-versatile"],
      apiKeyEnc: "ciphertext.tag",
      timeoutMs: 10000,
      maxTokens: 1024,
      temperature: 0.2,
      enabled: true,
      isDefault: false,
      priority: 2,
    });

    const req = new Request("http://localhost/api/settings/ai/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "groq-fast",
        name: "Groq Fast",
        protocolType: "openai-compatible",
        baseUrl: "https://api.groq.com/openai/v1",
        model: "llama-3.3-70b-versatile",
        apiKey: "gsk_test1234567890",
      }),
    });

    const res = await createProvider(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.provider.name).toBe("Groq Fast");
    // المفتاح المشفر محذوف من العرض
    expect(body.provider.apiKeyEnc).toBeUndefined();
    expect(body.provider.hasKey).toBe(true);
  });

  it("returns generic, non-cacheable provider settings errors without exception details", async () => {
    const marker = "synthetic-sensitive-detail";
    mocks.listProviders.mockRejectedValue(new Error(marker));
    mocks.saveProvider.mockRejectedValue(new Error(marker));
    mocks.getProviderById.mockResolvedValue({ id: "openai" });
    const valid = {
      id: "openai", name: "OpenAI", protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
    };
    const request = (method: string) => new Request("http://localhost/api/settings/ai/providers/openai", {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(valid),
    });
    const responses = [
      await getProviders(),
      await createProvider(request("POST")),
      await updateProvider(request("PUT"), { params: Promise.resolve({ id: "openai" }) }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(marker);
    }
    expect(mocks.saveProvider).toHaveBeenCalledTimes(2);
  });

  it("returns generic no-store errors when provider lookup or deletion fails", async () => {
    const marker = "synthetic-sensitive-detail";
    mocks.getProviderById.mockRejectedValue(new Error(marker));
    mocks.deleteProvider.mockRejectedValue(new Error(marker));
    const params = { params: Promise.resolve({ id: "openai" }) };
    const url = "http://localhost/api/settings/ai/providers/openai";
    const responses = [
      await updateProvider(new Request(url, { method: "PUT", body: "{}" }), params),
      await removeProvider(new Request(url, { method: "DELETE" }), params),
    ];
    for (const response of responses) {
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(marker);
    }
    expect(mocks.saveProvider).not.toHaveBeenCalled();
    expect(mocks.deleteProvider).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed provider settings before saving on both create and update", async () => {
    mocks.getProviderById.mockResolvedValue({ id: "openai" });
    const valid = {
      id: "openai", name: "OpenAI", protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
    };
    for (const body of [null, [], "invalid", 123,
      { ...valid, name: 123 }, { ...valid, baseUrl: {} },
      { ...valid, model: [] }, { ...valid, apiKey: null },
      { ...valid, apiEndpoint: 42 }, { ...valid, organizationId: {} },
      { ...valid, models: "gpt-4o-mini" }, { ...valid, models: [null] },
      { ...valid, enabled: "false" }, { ...valid, isDefault: 1 },
      { ...valid, isDefault: true, priority: "1" },
      { ...valid, isDefault: true, priority: 1.5 },
      { ...valid, isDefault: true, priority: 2147483648 },
      { ...valid, isDefault: true, priority: -2147483649 },
      { ...valid, isDefault: true, priority: null },
      { ...valid, taskModels: [] }, { ...valid, taskModels: "gpt-4o-mini" },
      { ...valid, taskModels: { chat: 123 } }, { ...valid, taskModels: { clinical: {} } },
    ]) {
      const request = (method: string) => new Request("http://localhost/api/settings/ai/providers/openai", {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      expect((await createProvider(request("POST"))).status).toBe(400);
      expect((await updateProvider(request("PUT"), { params: Promise.resolve({ id: "openai" }) })).status).toBe(400);
    }
    expect(mocks.saveProvider).not.toHaveBeenCalled();
  });

  it("يسمح للمدير بحذف مزود بنجاح", async () => {
    mocks.deleteProvider.mockResolvedValue({ ok: true });

    const req = new Request("http://localhost/api/settings/ai/providers/old-provider", {
      method: "DELETE",
    });

    const res = await removeProvider(req, { params: Promise.resolve({ id: "old-provider" }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mocks.deleteProvider).toHaveBeenCalledWith("old-provider", "admin", "admin");
  });

  it("يسمح للمدير بإعادة ترتيب أولويات المزودات بنجاح", async () => {
    mocks.reorderProviders.mockResolvedValue(undefined);

    const req = new Request("http://localhost/api/settings/ai/providers/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds: ["openai", "zai"] }),
    });

    const res = await reorderProviders(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mocks.reorderProviders).toHaveBeenCalledWith(["openai", "zai"], "admin");
  });

  it("rejects invalid reorder IDs before any registry write", async () => {
    for (const orderedIds of [[], ["openai", null], ["openai", 7],
      ["openai", {}], ["openai", ""], ["openai", " "],
      ["openai", " zai"], ["openai", "openai"]]) {
      const request = new Request("http://localhost/api/settings/ai/providers/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds }),
      });
      const response = await reorderProviders(request);
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(mocks.reorderProviders).not.toHaveBeenCalled();
  });

  it("returns a generic non-cacheable reorder error", async () => {
    const marker = "synthetic-sensitive-detail";
    mocks.reorderProviders.mockRejectedValue(new Error(marker));
    const request = new Request("http://localhost/api/settings/ai/providers/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds: ["openai", "zai"] }),
    });
    const response = await reorderProviders(request);
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain(marker);
    expect(mocks.reorderProviders).toHaveBeenCalledWith(["openai", "zai"], "admin");
  });

  it("tests the saved OpenAI credential with an empty JSON object", async () => {
    mocks.testProviderConnection.mockResolvedValue({ ok: true, message: "Synthetic", latencyMs: 1 });
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const result = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect((await result.json()).message).toBe("Synthetic");
    expect(mocks.testProviderConnection).toHaveBeenCalledWith("openai", undefined, "admin", "admin");
    expect(mocks.testProviderConnection).toHaveBeenCalledTimes(1);
  });

  it.each([null, [], "saved", 123, { apiKey: null }, { apiKey: 42 },
    { apiKey: "" }, { apiKey: " \t\n" }, { apikey: "synthetic" },
    { apiKey: "synthetic", unexpected: true }].map(body => [body]))(
    "does not test saved credentials on invalid request body %j",
    async (body) => {
      const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(mocks.testProviderConnection).not.toHaveBeenCalled();
    },
  );

  it("does not call the provider when the request body stream cannot be read", async () => {
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const reader = request.body!.getReader();
    try {
      const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
      expect(response.status).toBe(400);
      expect(mocks.testProviderConnection).not.toHaveBeenCalled();
    } finally {
      reader.releaseLock();
    }
  });

  it("does not expose unexpected exceptions from the connection registry", async () => {
    mocks.testProviderConnection.mockRejectedValue(new Error("synthetic-sensitive-detail"));
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: false, message: "تعذّر فحص الاتصال بالمزوّد.", latencyMs: 0,
    });
  });

  it("does not duplicate the saved-key warning already emitted by the real registry", async () => {
    const message = "Synthetic READY — اختبار مفتاح مؤقت فقط؛ لم يُعتمد المفتاح المحفوظ.";
    mocks.testProviderConnection.mockResolvedValue({ ok: true, message, latencyMs: 20 });
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "synthetic-temporary-key" }),
    });
    const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, message, latencyMs: 20 });
  });

  it("يسمح للمدير بإجراء اختبار اتصال للمزود", async () => {
    mocks.testProviderConnection.mockResolvedValue({
      ok: true,
      message: "الاتصال ناجح — النموذج glm-4.6 (180 م.ث)",
      latencyMs: 180,
    });

    const req = new Request("http://localhost/api/settings/ai/providers/zai/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apiKey: "sk-optional-temp-key" }),
    });

    const res = await testProvider(req, { params: Promise.resolve({ id: "zai" }) });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.latencyMs).toBe(180);
    expect(body.message).toContain("الاتصال ناجح");
    expect(body.message).toContain("اختبار مفتاح مؤقت فقط");
    expect(JSON.stringify(body)).not.toContain("sk-optional-temp-key");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
