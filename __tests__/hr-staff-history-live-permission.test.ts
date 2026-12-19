import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  session: vi.fn(), permission: vi.fn(), read: vi.fn(), write: vi.fn(), pool: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/db", () => ({ getPool: mocks.pool }));
vi.mock("@/lib/hr-temporal-read", () => ({ readHrRecordedHistory: mocks.read }));
vi.mock("@/lib/hr-temporal-write", () => ({ recordHrHistory: mocks.write }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.permission,
  staffRolePermissionDenied: () => Response.json({ message: "denied" }, { status: 403 }),
}));
import { GET, POST } from "../app/api/hr/staff/[id]/schedule-history/route";

const admin = { userId: 6, username: "demo", role: "admin" };
const url = "https://example.test/api/hr/staff/8/schedule-history";
const params = { params: Promise.resolve({ id: "8" }) };

beforeEach(() => { vi.resetAllMocks(); mocks.session.mockResolvedValue(admin); });

it("applies a current staff-management denial before reading or parsing a write", async () => {
  mocks.permission.mockResolvedValue(false);
  expect((await GET(new Request(url), params)).status).toBe(403);
  expect((await POST(new Request(url, { method: "POST", body: "not JSON" }), params)).status).toBe(403);
  expect(mocks.permission.mock.calls).toEqual([[admin, "canManageHrStaff"], [admin, "canManageHrStaff"]]);
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.pool).not.toHaveBeenCalled();
});
it("preserves existing role and login boundaries and the admitted successful path", async () => {
  mocks.permission.mockResolvedValue(true);
  mocks.session.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...admin, role: "doctor" });
  expect((await GET(new Request(url), params)).status).toBe(401);
  expect((await GET(new Request(url), params)).status).toBe(403);
  expect(mocks.permission).not.toHaveBeenCalled();
  mocks.read.mockResolvedValue({ revision: 3 });
  expect(await (await GET(new Request(url), params)).json()).toEqual({ revision: 3 });
  expect(mocks.permission).toHaveBeenCalledWith(admin, "canManageHrStaff");
});
