import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.SESSION_SECRET = "test-session-secret-0123456789-0123456789-abcdef";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  listProviders: vi.fn(),
  saveProvider: vi.fn(),
  deleteProvider: vi.fn(),
  reorderProviders: vi.fn(),
  testProviderConnection: vi.fn(),
  getProviderById: vi.fn(),
  getProvider: vi.fn(),
  consumeSecurityLimit: vi.fn(),
}));

vi.mock("@/lib/security-rate-limit", () => ({
  consumeSecurityLimit: mocks.consumeSecurityLimit,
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
    getAiProviderById: mocks.getProviderById,
    getAiProvider: mocks.getProvider,
  };
});

import { AiProviderCredentialConflictError } from "@/lib/ai-providers/registry";
import { GET as getProviders, POST as createProvider } from "../app/api/settings/ai/providers/route";
import { PUT as updateProvider, DELETE as removeProvider } from "../app/api/settings/ai/providers/[id]/route";
import { POST as reorderProviders } from "../app/api/settings/ai/providers/reorder/route";
import { POST as testProvider } from "../app/api/settings/ai/providers/[id]/test/route";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.consumeSecurityLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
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

  it("marks provider registry reads and writes as non-cacheable", async () => {
    const provider = {
      id: "openai", name: "Synthetic", protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
      models: ["gpt-4o-mini"], timeoutMs: 15000, maxTokens: 1024,
      temperature: 0.2, enabled: true, isDefault: true, priority: 1,
    };
    mocks.listProviders.mockResolvedValue([provider]);
    mocks.saveProvider.mockResolvedValue(provider);
    const read = await getProviders();
    expect(read.status).toBe(200);
    expect(read.headers.get("Cache-Control")).toBe("no-store");
    const create = await createProvider(new Request("http://localhost/api/settings/ai/providers", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(provider),
    }));
    expect(create.status).toBe(200);
    expect(create.headers.get("Cache-Control")).toBe("no-store");
    const invalid = await createProvider(new Request("http://localhost/api/settings/ai/providers", {
      method: "POST", body: JSON.stringify({}),
    }));
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("Cache-Control")).toBe("no-store");
    mocks.listProviders.mockRejectedValueOnce(new Error("synthetic"));
    const failed = await getProviders();
    expect(failed.status).toBe(500);
    expect(failed.headers.get("Cache-Control")).toBe("no-store");
    mocks.session.mockResolvedValueOnce({ role: "doctor" });
    const forbidden = await getProviders();
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("Cache-Control")).toBe("no-store");
    mocks.session.mockResolvedValueOnce(null);
    const unauthenticated = await getProviders();
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("Cache-Control")).toBe("no-store");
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

  it.each([new Error("synthetic-provider-secret"), "synthetic-provider-secret"])(
    "does not expose raw registry read errors to an authenticated administrator",
    async (failure) => {
      mocks.listProviders.mockRejectedValue(failure);
      const res = await getProviders();
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body).toEqual({ message: "تعذّر تحميل مزودي الذكاء الاصطناعي." });
      expect(JSON.stringify(body)).not.toContain("synthetic-provider-secret");
      expect(mocks.listProviders).toHaveBeenCalledTimes(1);
    },
  );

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

  describe("provider write error hygiene", () => {
    const input = {
      id: "openai", name: "Synthetic", protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
    };
    async function writeProvider(method: "POST" | "PUT") {
      const url = "http://localhost/api/settings/ai/providers" + (method === "PUT" ? "/openai" : "");
      const req = new Request(url, { method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input) });
      return method === "POST" ? createProvider(req) :
        updateProvider(req, { params: Promise.resolve({ id: "openai" }) });
    }
    beforeEach(() => {
      mocks.getProvider.mockResolvedValue({ id: "openai" });
    });
    it.each(["POST", "PUT"] as const)("redacts unexpected %s persistence failures", async (method) => {
      for (const failure of [new Error("synthetic-write-secret"), "synthetic-write-secret"]) {
        mocks.saveProvider.mockRejectedValueOnce(failure);
        const response = await writeProvider(method);
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({
          message: method === "POST" ? "تعذّر حفظ المزود." : "تعذّر تحديث المزود.",
        });
      }
      expect(mocks.saveProvider).toHaveBeenCalledTimes(2);
    });
    it.each(["POST", "PUT"] as const)("preserves actionable credential conflict on %s", async (method) => {
      mocks.saveProvider.mockRejectedValueOnce(new AiProviderCredentialConflictError());
      const response = await writeProvider(method);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ message: "يلزم إدخال مفتاحًا جديدًا عند تغيير وجهة اتصال المزود أو بروتوكوله أو مؤسسته، وإزالة الترويسات السابقة أو استبدال قيمها." });
      expect(mocks.saveProvider).toHaveBeenCalledTimes(1);
    });
  });

  it.each(["POST", "PUT"] as const)("rejects coercible provider settings on %s before persistence", async (method) => {
    mocks.getProvider.mockResolvedValue({ id: "openai" });
    const url = "http://localhost/api/settings/ai/providers" + (method === "PUT" ? "/openai" : "");
    const request = new Request(url, {
      method, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "openai", name: "Synthetic", protocolType: "openai-compatible",
        baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
        enabled: "false", maxTokens: "1024",
      }),
    });
    const result = method === "POST" ? await createProvider(request) :
      await updateProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(result.status).toBe(400);
    expect(mocks.saveProvider).not.toHaveBeenCalled();
  });

  it.each([
    { models: "gpt-4o-mini" },
    { models: { chat: "gpt-4o-mini" } },
    { models: [42] },
    { models: [""] },
    { taskModels: ["gpt-4o-mini"] },
    { taskModels: { chat: 42 } },
    { taskModels: { chat: "invalid model" } },
  ])("rejects malformed model collections on both writes: %j", async (fields) => {
    mocks.getProvider.mockResolvedValue({ id: "openai" });
    for (const method of ["POST", "PUT"] as const) {
      const request = new Request("http://localhost/api/settings/ai/providers/openai", {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "openai", name: "Synthetic", protocolType: "openai-compatible",
          baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", ...fields,
        }),
      });
      const response = method === "POST" ? await createProvider(request) :
        await updateProvider(request, { params: Promise.resolve({ id: "openai" }) });
      expect(response.status).toBe(400);
      expect(mocks.saveProvider).not.toHaveBeenCalled();
    }
  });

  it("rejects malformed create fields without calling persistence", async () => {
    const req = new Request("http://localhost/api/settings/ai/providers", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: 42, name: "Synthetic" }),
    });
    const res = await createProvider(req);
    expect(res.status).toBe(400);
    expect(mocks.saveProvider).not.toHaveBeenCalled();
  });

  it.each([null, [], "synthetic", 42].map(body => ({ body })))(
    "rejects non-object update body without calling persistence (%#)",
    async ({ body }) => {
      mocks.getProvider.mockResolvedValue({ id: "openai" });
      const req = new Request("http://localhost/api/settings/ai/providers/openai", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const res = await updateProvider(req, { params: Promise.resolve({ id: "openai" }) });
      expect(res.status).toBe(400);
      expect(mocks.saveProvider).not.toHaveBeenCalled();
    },
  );

  it.each([new Error("synthetic-lookup-secret"), "synthetic-lookup-secret"])(
    "returns a generic error when update lookup fails",
    async (failure) => {
      mocks.getProvider.mockRejectedValueOnce(failure);
      const req = new Request("http://localhost/api/settings/ai/providers/openai", {
        method: "PUT", body: JSON.stringify({}),
      });
      const res = await updateProvider(req, { params: Promise.resolve({ id: "openai" }) });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ message: "تعذّر تحميل المزود." });
      expect(mocks.saveProvider).not.toHaveBeenCalled();
    },
  );

  it.each([new Error("synthetic-delete-secret"), "synthetic-delete-secret"])(
    "returns a generic error when deletion fails unexpectedly",
    async (failure) => {
      mocks.deleteProvider.mockRejectedValueOnce(failure);
      const req = new Request("http://localhost/api/settings/ai/providers/openai", { method: "DELETE" });
      const res = await removeProvider(req, { params: Promise.resolve({ id: "openai" }) });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ message: "تعذّر حذف المزود." });
      expect(mocks.deleteProvider).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves the last-provider deletion guard", async () => {
    mocks.deleteProvider.mockResolvedValue({ ok: false, message: "لا يمكن حذف المزود الوحيد في النظام." });
    const req = new Request("http://localhost/api/settings/ai/providers/openai", { method: "DELETE" });
    const res = await removeProvider(req, { params: Promise.resolve({ id: "openai" }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "لا يمكن حذف المزود الوحيد في النظام." });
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

  it.each([[["openai", 42]], [["openai", null]], [["openai", {}]],
    [["openai", "openai"]], [["openai", " "]]])(
    "rejects invalid or duplicate provider reorder ids %j before persistence",
    async (orderedIds) => {
      const req = new Request("http://localhost/api/settings/ai/providers/reorder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds }),
      });
      const res = await reorderProviders(req);
      expect(res.status).toBe(400);
      expect(mocks.reorderProviders).not.toHaveBeenCalled();
    },
  );

  it.each([new Error("synthetic-reorder-secret"), "synthetic-reorder-secret"])(
    "does not expose raw provider reorder errors",
    async (failure) => {
      mocks.reorderProviders.mockRejectedValue(failure);
      const req = new Request("http://localhost/api/settings/ai/providers/reorder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds: ["openai", "zai"] }),
      });
      const res = await reorderProviders(req);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ message: "تعذّر حفظ الترتيب." });
      expect(mocks.reorderProviders).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    new Error("synthetic-private-driver-detail"),
    new Error("Authorization: Bearer synthetic-credential"),
    "synthetic-non-error-detail",
  ])("does not expose unexpected provider connection exceptions", async (failure) => {
    mocks.testProviderConnection.mockRejectedValueOnce(failure);
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false, message: "تعذّر فحص الاتصال بالمزوّد.", latencyMs: 0,
    });
    expect(mocks.testProviderConnection).toHaveBeenCalledTimes(1);
  });

  it("does not call a paid provider when rate-limit accounting is unavailable", async () => {
    mocks.consumeSecurityLimit.mockRejectedValueOnce(new Error("synthetic-private-limiter-detail"));
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const result = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(result.status).toBe(503);
    expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(await result.json()).toEqual({ ok: false, message: "تعذّر التحقق من حدّ استخدام المزود؛ أعد المحاولة لاحقًا.", latencyMs: 0 });
    expect(mocks.consumeSecurityLimit).toHaveBeenCalledWith(expect.objectContaining({
      scope: "ai-provider-test", failClosed: true,
    }));
    expect(mocks.testProviderConnection).not.toHaveBeenCalled();
  });

  it("preserves rate-limit denial and Retry-After without calling the provider", async () => {
    mocks.consumeSecurityLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 23 });
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    const result = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(result.status).toBe(429);
    expect(result.headers.get("Retry-After")).toBe("23");
    expect(mocks.testProviderConnection).not.toHaveBeenCalled();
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
    expect(await result.json()).toEqual({ ok: true, message: "Synthetic", latencyMs: 1 });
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
    expect(body.message).not.toContain("sk-optional-temp-key");
  });
});


describe("connection test responses are never cacheable", () => {
  it.each([401, 403, 400, 429, 503, 500, 200])("sends no-store on status %i", async (status) => {
    mocks.session.mockResolvedValue(status === 401 ? null : {
      userId: 1, username: "synthetic-admin", role: status === 403 ? "doctor" : "admin",
    });
    if (status === 429) mocks.consumeSecurityLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 17 });
    if (status === 503) mocks.consumeSecurityLimit.mockRejectedValue(new Error("synthetic limiter"));
    if (status === 500) mocks.testProviderConnection.mockRejectedValue(new Error("synthetic registry"));
    if (status === 200) mocks.testProviderConnection.mockResolvedValue({ ok: true, message: "Synthetic", latencyMs: 1 });
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: status === 400 ? "null" : "{}",
    });
    const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    if (status === 429) expect(response.headers.get("Retry-After")).toBe("17");
    if (status !== 500 && status !== 200) expect(mocks.testProviderConnection).not.toHaveBeenCalled();
  });
  it("marks malformed JSON responses no-store without a provider call", async () => {
    mocks.session.mockResolvedValue({ userId: 1, username: "synthetic-admin", role: "admin" });
    const request = new Request("http://localhost/api/settings/ai/providers/openai/test", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
    });
    const response = await testProvider(request, { params: Promise.resolve({ id: "openai" }) });
    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.testProviderConnection).not.toHaveBeenCalled();
  });
});

describe("provider mutation responses are never cacheable", () => {
  it.each([
    ["PUT", 401], ["PUT", 403], ["PUT", 404], ["PUT", 400], ["PUT", 409], ["PUT", 500], ["PUT", 200],
    ["DELETE", 401], ["DELETE", 403], ["DELETE", 400], ["DELETE", 500], ["DELETE", 200],
    ["REORDER", 401], ["REORDER", 403], ["REORDER", 400], ["REORDER", 500], ["REORDER", 200],
  ] as const)("sends no-store on %s status %i", async (operation, status) => {
    mocks.session.mockResolvedValue(status === 401 ? null : {
      userId: 1, username: "synthetic-admin", role: status === 403 ? "doctor" : "admin",
    });
    const provider = {
      id: "openai", name: "Synthetic", protocolType: "openai-compatible",
      baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini",
      models: ["gpt-4o-mini"], timeoutMs: 15000, maxTokens: 1024,
      temperature: 0.2, enabled: true, isDefault: true, priority: 1,
    };
    mocks.getProvider.mockResolvedValue(status === 404 ? null : provider);
    mocks.saveProvider.mockResolvedValue(provider);
    mocks.deleteProvider.mockResolvedValue({ ok: status !== 400 });
    mocks.reorderProviders.mockResolvedValue(undefined);
    if (status === 409) mocks.saveProvider.mockRejectedValue(new AiProviderCredentialConflictError());
    if (status === 500) {
      mocks.saveProvider.mockRejectedValue(new Error("synthetic"));
      mocks.deleteProvider.mockRejectedValue(new Error("synthetic"));
      mocks.reorderProviders.mockRejectedValue(new Error("synthetic"));
    }
    const params = { params: Promise.resolve({ id: "openai" }) };
    const request = new Request("http://localhost/api/settings/ai/providers/" +
      (operation === "REORDER" ? "reorder" : "openai"), {
      method: operation === "REORDER" ? "POST" : operation,
      headers: { "Content-Type": "application/json" },
      ...(operation === "DELETE" ? {} : { body: JSON.stringify(status === 400 ? {} :
        operation === "REORDER" ? { orderedIds: ["openai", "zai"] } : provider) }),
    });
    const response = operation === "PUT" ? await updateProvider(request, params) :
      operation === "DELETE" ? await removeProvider(request, params) : await reorderProviders(request);
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});
