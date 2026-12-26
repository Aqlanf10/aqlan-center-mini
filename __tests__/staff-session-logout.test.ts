import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ revoke: vi.fn(), user: vi.fn(), headers: vi.fn(), cookies: vi.fn() }));
vi.mock("../lib/db", () => ({ revokeStaffSession: mocks.revoke, findUserByUsername: mocks.user }));
vi.mock("next/headers", () => ({ headers: mocks.headers, cookies: mocks.cookies }));
import { createSessionToken, newStaffSessionId, readSessionToken, sessionCredentialVersion, sessionRevocationKey } from "../lib/auth";
import { requireSession } from "../lib/session";
import { POST } from "../app/api/auth/logout/route";
const payload = () => ({ userId: 1, username: "synthetic", role: "admin", expiresAt: Date.now()+60_000,
  credentialVersion: sessionCredentialVersion("synthetic-hash"), sessionId: newStaffSessionId() });
const req = (cookie?: string, bearer?: string) => new Request("https://clinic.example/api/auth/logout", {
  method: "POST", headers: { ...(cookie ? { Cookie: `aqlan_flow_session=${cookie}` } : {}), ...(bearer !== undefined ? { Authorization: bearer } : {}) },
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "synthetic-logout-only-session-secret-0123456789");
  mocks.revoke.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());
describe("staff logout security", () => {
  it("issues distinct session ids and derives stable digests across live enrichment", () => {
    const p = payload(), q = { ...p, sessionId: newStaffSessionId() };
    expect(sessionRevocationKey(p)).toMatch(/^[a-f0-9]{64}$/);
    expect(sessionRevocationKey({ ...p, partyId: 99 })).toBe(sessionRevocationKey(p));
    expect(sessionRevocationKey(q)).not.toBe(sessionRevocationKey(p));
    expect(readSessionToken(createSessionToken(p)+".")).toBeNull();
  });
  it("persists only selected cookie before clearing cookie and preview", async () => {
    const p = payload();
    const out = await POST(req(createSessionToken(p)));
    expect(out.status).toBe(200);
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(p);
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(out.headers.get("set-cookie")).toContain("aqlan_portal_preview");
  });
  it("selects bearer exclusively and retains unrelated cookie", async () => {
    const p = payload();
    const out = await POST(req(createSessionToken(payload()), `Bearer ${createSessionToken(p)}`));
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toBeNull();
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith(p);
  });
  it("does not falsely confirm logout on failed storage", async () => {
    mocks.revoke.mockRejectedValue(new Error("synthetic persistence outage"));
    const out = await POST(req(createSessionToken(payload())));
    expect(out.status).toBe(503);
    expect(out.headers.get("set-cookie")).toBeNull();
    expect(await out.text()).not.toContain("synthetic persistence outage");
  });
  it("does not fall back to cookie on invalid or empty bearer", async () => {
    const token = createSessionToken(payload());
    mocks.cookies.mockResolvedValue({ get: () => ({ value: token }) });
    for (const bearer of ["Bearer", "Bearer invalid"]) {
      mocks.headers.mockResolvedValue(new Headers({ Authorization: bearer }));
      expect(await requireSession()).toBeNull();
      expect((await POST(req(token, bearer))).headers.get("set-cookie")).toBeNull();
    }
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
