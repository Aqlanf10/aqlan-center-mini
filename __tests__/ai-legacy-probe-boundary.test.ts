import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), quota: vi.fn(), test: vi.fn(), query: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/security-rate-limit", () => ({ consumeSecurityLimit: mocks.quota }));
vi.mock("../lib/db", () => ({ getPool: () => ({ query: mocks.query }), recordAudit: mocks.audit }));
vi.mock("../lib/ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/ai")>(), testAiConnection: mocks.test,
}));

import { POST } from "../app/api/settings/ai/test/route";
import { encryptSecret } from "../lib/secretbox";

const makeRequest = (body: unknown) => new Request("http://localhost/api/settings/ai/test", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

beforeEach(() => {
  vi.resetAllMocks();
  process.env.SESSION_SECRET = "test-session-secret-0123456789-0123456789-abcdef";
  mocks.session.mockResolvedValue({ userId: 1, username: "synthetic-admin", role: "admin" });
  mocks.quota.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mocks.test.mockResolvedValue({ ok: true, message: "Synthetic", latencyMs: 1 });
  mocks.query.mockResolvedValue({ rows: [], rowCount: 1 });
  mocks.audit.mockResolvedValue(undefined);
});

describe("legacy AI probe HTTP boundary", () => {
  it("shares the provider quota and no-store contract for explicit saved-key tests", async () => {
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.quota).toHaveBeenCalledWith(expect.objectContaining({
      scope: "ai-provider-test", identifier: "synthetic-admin", failClosed: true,
    }));
    expect(mocks.test).toHaveBeenCalledWith({ apiKey: undefined }, "synthetic-admin", "admin");
  });

  it.each([null, [], 42, { apiKey: "" }, { apiKey: " " }, { apiKey: null }, { apikey: "synthetic" }].map(body => [body]))(
    "rejects an ambiguous body before the paid probe: %j", async (body) => {
      const res = await POST(makeRequest(body));
      expect(res.status).toBe(400);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(mocks.test).not.toHaveBeenCalled();
    },
  );

  it("rejects a broken stream instead of using the saved key", async () => {
    const req = makeRequest({});
    const reader = req.body!.getReader();
    try {
      expect((await POST(req)).status).toBe(400);
      expect(mocks.test).not.toHaveBeenCalled();
    } finally { reader.releaseLock(); }
  });

  it("fails closed when quota storage is unavailable", async () => {
    mocks.quota.mockRejectedValue(new Error("synthetic storage error"));
    const res = await POST(makeRequest({}));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.test).not.toHaveBeenCalled();
  });

  it("denies a limited admin and an unauthorized receptionist", async () => {
    mocks.quota.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const limited = await POST(makeRequest({}));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("12");
    mocks.session.mockResolvedValue({ userId: 2, username: "synthetic-reception", role: "reception" });
    expect((await POST(makeRequest({}))).status).toBe(403);
    expect(mocks.test).not.toHaveBeenCalled();
  });
});

describe("legacy OpenAI saved-key evidence", () => {
  function savedRow() {
    mocks.query.mockResolvedValueOnce({ rows: [{
      enabled: true, provider: "openai", base_url: "https://api.openai.com/v1",
      model: "gpt-4o-mini", api_key_enc: encryptSecret("synthetic-saved-key"),
      last_test_at: null, last_test_ok: null, last_test_message: null, updated_by: null, updated_at: null,
      saved_revision: "2026-12-09 00:00:00.000001+00",
    }] });
  }
  const response = (text: string) => vi.fn(async () => new Response(JSON.stringify({
    model: "gpt-4o-mini-synthetic", choices: [{ finish_reason: "stop", message: { content: text } }],
  })));

  it("requires READY, records the actual model, and requests no storage", async () => {
    const { testAiConnection } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    savedRow();
    const fetchImpl = response("READY");
    const result = await testAiConnection({}, "synthetic-admin", "admin", fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(true);
    expect(result.message).toContain("gpt-4o-mini-synthetic");
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[1][0]).toContain("UPDATE ai_settings");
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(call[1].body))).toMatchObject({ store: false, max_completion_tokens: 256 });
  });

  it("rejects a successful response if the saved configuration changed during the probe", async () => {
    const { testAiConnection } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    savedRow();
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const result = await testAiConnection({}, "synthetic-admin", "admin",
      response("READY") as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("تغيّرت إعدادات المزود");
    const [sql, params] = mocks.query.mock.calls[1];
    expect(sql).toContain("api_key_enc IS NOT DISTINCT FROM $3");
    expect(sql).toContain("enabled = $4 AND provider = $5 AND base_url = $6 AND model = $7");
    expect(sql).toContain("updated_at::text IS NOT DISTINCT FROM $8");
    expect(params.slice(3)).toEqual([true, "openai", "https://api.openai.com/v1", "gpt-4o-mini", "2026-12-09 00:00:00.000001+00"]);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ ok: false }),
    }));
  });

  it("invalidates saved probe evidence on a settings save", async () => {
    const { saveAiSettings } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    await saveAiSettings({ enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini" }, "synthetic-admin", "admin");
    const sql = mocks.query.mock.calls[0][0];
    expect(sql).toContain("last_test_at = NULL");
    expect(sql).toContain("last_test_ok = NULL");
    expect(sql).toContain("last_test_message = NULL");
  });

  it("does not call a provider when saved proof has no exact revision", async () => {
    const { testAiConnection } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    mocks.query.mockResolvedValueOnce({ rows: [{
      enabled: true, provider: "openai", base_url: "https://api.openai.com/v1",
      model: "gpt-4o-mini", api_key_enc: encryptSecret("synthetic-saved-key"), saved_revision: null,
    }] });
    const fetchImpl = response("READY");
    const result = await testAiConnection({}, "synthetic-admin", "admin", fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("does not rebind a saved credential to a changed destination", async () => {
    const { saveAiSettings } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    mocks.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(saveAiSettings({ enabled: true, provider: "openai",
      baseUrl: "https://synthetic.example/v1", model: "gpt-4o-mini" }, "synthetic-admin", "admin"))
      .rejects.toThrow("أدخل مفتاحًا جديدًا");
    expect(mocks.query.mock.calls[0][0]).toContain("ai_settings.base_url = EXCLUDED.base_url");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("never changes saved evidence for a successful or failed temporary key", async () => {
    const { testAiConnection } = await vi.importActual<typeof import("../lib/ai")>("../lib/ai");
    for (const text of ["READY", "not READY"]) {
      mocks.query.mockClear();
      savedRow();
      const result = await testAiConnection({ apiKey: "synthetic-temporary-key" }, "synthetic-admin", "admin",
        response(text) as unknown as typeof fetch);
      expect(result.ok).toBe(text === "READY");
      if (result.ok) expect(result.message).toContain("اختبار مفتاح مؤقت فقط");
      expect(mocks.query).toHaveBeenCalledTimes(1);
      expect(mocks.query.mock.calls[0][0]).toContain("SELECT");
    }
    expect(mocks.audit).toHaveBeenCalledTimes(2);
  });
});
