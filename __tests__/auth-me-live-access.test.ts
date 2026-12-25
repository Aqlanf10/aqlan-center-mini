import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  user: vi.fn(),
  owner: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ findUserByUsername: mocks.user }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mocks.owner }));
import { GET } from "../app/api/auth/me/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ userId: 7, username: "synthetic", role: "doctor", partyId: 99 });
  mocks.owner.mockResolvedValue({ isVerifiedOwner: false, state: "unbound" });
});
it("never returns broad role-default access when the second live row lookup fails", async () => {
  for (const absent of [null, undefined]) {
    mocks.user.mockResolvedValue(absent);
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).not.toHaveProperty("effectivePermissions");
  }
  mocks.user.mockRejectedValue(new Error("synthetic lookup outage"));
  expect((await GET()).status).toBe(503);
});
it("rejects changed accounts and does not resurrect the old clinician ID on a valid unlink", async () => {
  mocks.user.mockResolvedValue({ id: 8, username: "synthetic", isActive: true, role: "doctor", partyId: null });
  expect((await GET()).status).toBe(401);
  mocks.user.mockResolvedValue({ id: 7, username: "synthetic", isActive: false, role: "doctor", partyId: null });
  expect((await GET()).status).toBe(401);
  mocks.user.mockResolvedValue({ id: 7, username: "synthetic", isActive: true, role: "doctor", partyId: null,
    permissions: { canViewPatients: false, moduleVisibility: { patients: false } } });
  const response = await GET();
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload.doctorPartyId).toBeNull();
  expect(payload.effectivePermissions.canViewPatients).toBe(false);
  expect(payload.moduleVisibility.patients).toBe(false);
});
