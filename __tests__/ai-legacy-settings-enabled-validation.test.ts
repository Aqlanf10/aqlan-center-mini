import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/ai", () => ({
  isAiProvider: (value: unknown) => value === "openai",
  validateAiInput: () => null,
  getAiSettings: mocks.read,
  saveAiSettings: mocks.save,
  toAiSettingsView: () => ({ hasKey: true }),
}));

import { GET, PUT } from "../app/api/settings/ai/route";
import { SETTINGS_BODY_LIMIT_BYTES } from "../lib/security-limits";

const base = {
  provider: "openai", baseUrl: "https://api.openai.com/v1",
  model: "synthetic-model", apiKey: "synthetic-key",
};
const request = (body: unknown) => new Request("http://localhost/api/settings/ai", {
  method: "PUT", headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("legacy AI settings require explicit enablement", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ username: "synthetic-admin", role: "admin" });
    mocks.read.mockResolvedValue({ hasKey: true });
    mocks.save.mockResolvedValue(undefined);
  });

  it.each([undefined, null, "true", "false", 0, 1, {}, []].map(enabled => [enabled]))(
    "rejects malformed or omitted enabled value %j without reading or saving settings",
    async (enabled) => {
      const response = await PUT(request({ ...base, enabled }));
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    },
  );

  it.each([null, [], "invalid", 7].map(body => [body]))(
    "rejects non-object JSON %j before side effects",
    async (body) => {
      const response = await PUT(request(body));
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])("preserves an explicit boolean %s", async (enabled) => {
    const response = await PUT(request({ ...base, enabled }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.save).toHaveBeenCalledWith(
      { ...base, enabled }, "synthetic-admin", "admin",
    );
  });

  it.each([
    ["malformed JSON", "{", undefined, 400],
    ["empty body", "", undefined, 400],
    ["declared oversized body", "{}", String(SETTINGS_BODY_LIMIT_BYTES + 1), 413],
    ["oversized body without declared length", "x".repeat(Math.floor(SETTINGS_BODY_LIMIT_BYTES) + 1), undefined, 413],
  ] as const)("fails closed without caching or settings side effects: %s", async (_name, body, length, status) => {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (length !== undefined) headers.set("Content-Length", length);
    const response = await PUT(new Request("http://localhost/api/settings/ai", {
      method: "PUT", headers, body,
    }));
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("fails closed for a consumed body stream without caching or settings side effects", async () => {
    const consumed = request({ ...base, enabled: true });
    await consumed.text();
    const response = await PUT(consumed);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });


  it("prevents caching of authorized settings reads", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    [null, 401],
    [{ username: "synthetic-doctor", role: "doctor" }, 403],
  ] as const)("prevents caching of denied GET and PUT responses", async (session, status) => {
    mocks.session.mockResolvedValue(session);
    for (const response of [await GET(), await PUT(request({ ...base, enabled: true }))]) {
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("prevents caching and disclosure of internal settings errors", async () => {
    const marker = "synthetic-sensitive-error";
    mocks.read.mockRejectedValue(new Error(marker));
    mocks.save.mockRejectedValue(new Error(marker));
    for (const response of [await GET(), await PUT(request({ ...base, enabled: true }))]) {
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).not.toContain(marker);
    }
  });
});
