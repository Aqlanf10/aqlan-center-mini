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

import { PUT } from "../app/api/settings/ai/route";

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
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    },
  );

  it.each([null, [], "invalid", 7].map(body => [body]))(
    "rejects non-object JSON %j before side effects",
    async (body) => {
      expect((await PUT(request(body))).status).toBe(400);
      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])("preserves an explicit boolean %s", async (enabled) => {
    expect((await PUT(request({ ...base, enabled }))).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      { ...base, enabled }, "synthetic-admin", "admin",
    );
  });
});
