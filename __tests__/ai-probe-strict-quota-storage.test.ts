import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ consume: vi.fn() }));
vi.mock("../lib/db", () => ({ consumeLoginAttempt: mocks.consume }));

import { consumeSecurityLimit } from "../lib/security-rate-limit";

const spec = { scope: "ai-provider-test", identifier: "synthetic-admin",
  maximum: 4, windowMinutes: 1, headers: new Headers() };

describe("paid provider quota storage (synthetic only)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("SESSION_SECRET", "synthetic-session-secret-01234567890123456789");
    vi.stubEnv("TRUST_PROXY", "false");
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("fails closed on storage outage only when requested", async () => {
    mocks.consume.mockRejectedValue(new Error("synthetic internal failure"));
    await expect(consumeSecurityLimit({ ...spec, failClosed: true })).rejects.toThrow("Security quota unavailable");
    await expect(consumeSecurityLimit(spec)).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it("fails closed when the HMAC secret is missing", async () => {
    vi.stubEnv("SESSION_SECRET", "");
    await expect(consumeSecurityLimit({ ...spec, failClosed: true })).rejects.toThrow("Security quota unavailable");
    expect(mocks.consume).not.toHaveBeenCalled();
  });

  it("preserves a successful quota result", async () => {
    mocks.consume.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    await expect(consumeSecurityLimit({ ...spec, failClosed: true })).resolves.toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(mocks.consume).toHaveBeenCalledTimes(1);
  });
});
