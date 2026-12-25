import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  hasPermission: vi.fn(),
  limit: vi.fn(),
  probe: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.hasPermission,
  staffRolePermissionDenied: () =>
    new Response(JSON.stringify({ message: "صلاحية غير ممنوحة." }), {
      status: 403,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    }),
}));
vi.mock("@/lib/security-rate-limit", () => ({ consumeSecurityLimit: mocks.limit }));
vi.mock("@/lib/ai-providers/registry", () => ({ testAiProviderConnection: mocks.probe }));

import { POST } from "../app/api/settings/ai/providers/[id]/test/route";
import { AI_PROVIDER_TEST_RATE_LIMIT } from "@/lib/security-limits";

const endpoint = "http://localhost/api/settings/ai/providers/openai/test";
const context = () => ({ params: Promise.resolve({ id: "openai" }) });
const request = (body: unknown = {}) => new Request(endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("AI provider probe rate-limit boundary (synthetic only)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ userId: 1, username: "synthetic-admin", role: "admin" });
    mocks.hasPermission.mockResolvedValue(true);
    mocks.limit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.probe.mockResolvedValue({ ok: true, message: "Synthetic", latencyMs: 1 });
  });

  it.each([{}, { apiKey: "synthetic-temporary-credential" }])(
    "blocks saved and temporary probes when the quota is exhausted: %j",
    async (body) => {
      mocks.limit.mockResolvedValue({ allowed: false, retryAfterSeconds: 37 });
      const response = await POST(request(body), context());
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe("37");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(mocks.probe).not.toHaveBeenCalled();
      expect(mocks.limit).toHaveBeenCalledTimes(1);
      expect(mocks.limit).toHaveBeenCalledWith(expect.objectContaining({
        scope: "ai-provider-test",
        identifier: "synthetic-admin",
        failClosed: true,
        maximum: AI_PROVIDER_TEST_RATE_LIMIT.maximum,
        windowMinutes: AI_PROVIDER_TEST_RATE_LIMIT.windowMinutes,
      }));
    },
  );

  it("does not let a different credential bypass the same actor quota", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: true, retryAfterSeconds: 0 })
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 0 });
    const first = await POST(request(), context());
    const second = await POST(request({ apiKey: "synthetic-temporary-credential" }), context());
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("1");
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    expect(mocks.probe).toHaveBeenCalledWith("openai", undefined, "synthetic-admin", "admin");
    expect(mocks.limit.mock.calls.map(([spec]) => [spec.scope, spec.identifier])).toEqual([
      ["ai-provider-test", "synthetic-admin"],
      ["ai-provider-test", "synthetic-admin"],
    ]);
  });

  it.each([{}, { apiKey: "synthetic-temporary-credential" }])(
    "does not invoke a paid probe when quota storage is unavailable: %j",
    async (body) => {
      mocks.limit.mockRejectedValue(new Error("synthetic-sensitive-quota-detail"));
      const response = await POST(request(body), context());
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain("synthetic-sensitive-quota-detail");
      expect(mocks.probe).not.toHaveBeenCalled();
    },
  );

  it("cannot bypass the actor quota by switching providers", async () => {
    mocks.limit.mockResolvedValueOnce({ allowed: true, retryAfterSeconds: 0 })
      .mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 19 });
    const first = await POST(request(), context());
    const second = await POST(request({ apiKey: "synthetic-other-provider-key" }), {
      params: Promise.resolve({ id: "synthetic-other-provider" }),
    });
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("19");
    expect(second.headers.get("cache-control")).toBe("no-store");
    expect(mocks.probe).toHaveBeenCalledTimes(1);
    expect(mocks.limit.mock.calls.map(([spec]) => [spec.scope, spec.identifier, spec.failClosed])).toEqual([
      ["ai-provider-test", "synthetic-admin", true],
      ["ai-provider-test", "synthetic-admin", true],
    ]);
  });

  it("rejects a missing session without consuming quota or contacting a provider", async () => {
    mocks.session.mockResolvedValue(null);
    const response = await POST(request({ apiKey: "synthetic-temporary-credential" }), context());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it("rejects an unauthorized actor before consuming quota or invoking a provider", async () => {
    mocks.session.mockResolvedValue({ userId: 2, username: "synthetic-doctor", role: "doctor" });
    const response = await POST(request(), context());
    expect(response.status).toBe(403);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.probe).not.toHaveBeenCalled();
  });

  it("rejects a restricted admin without canEditOperationalSettings before consuming quota", async () => {
    mocks.hasPermission.mockResolvedValue(false);
    const response = await POST(request(), context());
    expect(response.status).toBe(403);
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.probe).not.toHaveBeenCalled();
  });
});
