import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  user: vi.fn(),
  quota: vi.fn(),
  settings: vi.fn(),
  external: vi.fn(),
  internal: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/db", () => ({
  findUserByUsername: mocks.user,
  getSettingsSafe: vi.fn(),
  personNameTokens: vi.fn(),
  recordAudit: mocks.audit,
}));
vi.mock("@/lib/security-rate-limit", () => ({ consumeSecurityLimit: mocks.quota }));
vi.mock("@/lib/ai", () => ({ aiChat: mocks.external, getAiSettings: mocks.settings }));
vi.mock("@/lib/assistant-engine", () => ({
  processAssistantQuery: mocks.internal,
  detectPromptInjection: vi.fn(),
}));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: vi.fn() }));
vi.mock("@/lib/reports", () => ({ dbTodayISO: vi.fn() }));

import { POST } from "../app/api/ai/chat/route";
import { AI_CHAT_BODY_LIMIT_BYTES, AI_CHAT_RATE_LIMIT } from "@/lib/security-limits";

const request = () => new Request("http://localhost/api/ai/chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message: "Synthetic quota witness" }),
});

describe("AI chat distributed quota boundary (synthetic only)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ username: "synthetic-doctor", role: "doctor" });
    mocks.user.mockResolvedValue({ id: 42, isActive: true });
    mocks.quota.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.settings.mockResolvedValue({ enabled: false });
  });

  function expectNoProcessing() {
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.internal).not.toHaveBeenCalled();
    expect(mocks.external).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  }

  it("fails closed without exposing quota storage errors or contacting either engine", async () => {
    mocks.quota.mockRejectedValue(new Error("synthetic-private-storage-detail"));
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).not.toContain("synthetic-private-storage-detail");
    expect(mocks.quota).toHaveBeenCalledTimes(1);
    expect(mocks.quota).toHaveBeenCalledWith(expect.objectContaining({
      scope: "ai-chat",
      identifier: "42",
      maximum: AI_CHAT_RATE_LIMIT.maximum,
      windowMinutes: AI_CHAT_RATE_LIMIT.windowMinutes,
      failClosed: true,
    }));
    expectNoProcessing();
  });

  it("preserves 429 and Retry-After when quota is exhausted", async () => {
    mocks.quota.mockResolvedValue({ allowed: false, retryAfterSeconds: 23 });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("23");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expectNoProcessing();
  });

  it("rejects missing sessions before quota consumption", async () => {
    mocks.session.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.quota).not.toHaveBeenCalled();
    expectNoProcessing();
  });

  it.each([
    { body: "{", status: 400 },
    { body: "x".repeat(AI_CHAT_BODY_LIMIT_BYTES + 1), status: 413 },
  ])("prevents caching bounded body errors ($status)", async ({ body, status }) => {
    const response = await POST(new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expectNoProcessing();
  });

  it("continues into settings after quota succeeds", async () => {
    const response = await POST(request());
    expect(response.status).toBe(503); // synthetic disabled setting, not quota outage
    expect(mocks.settings).toHaveBeenCalledTimes(1);
    expect(mocks.external).not.toHaveBeenCalled();
  });
});
