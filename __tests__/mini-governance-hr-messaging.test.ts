
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(), grant: vi.fn(), summary: vi.fn(), listTasks: vi.fn(),
  conversations: vi.fn(), unread: vi.fn(), urgent: vi.fn(), user: vi.fn(),
  leaves: vi.fn(), balances: vi.fn(), owner: vi.fn(), patientAccess: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.grant,
  staffRolePermissionDenied: (_role: string, key: string) =>
    Response.json({ key }, { status: 403, headers: { "Cache-Control": "private, no-store" } }),
}));
vi.mock("@/lib/hr", () => ({
  canManageStaff: (role: string) => role === "admin",
  canUseTasks: (role: string) => ["admin", "doctor", "reception"].includes(role),
  listTasks: mocks.listTasks,
}));
vi.mock("@/lib/hr-payroll", () => ({ getHrReportSummary: mocks.summary }));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  staffConversationList: mocks.conversations,
  unreadMessageCount: mocks.unread,
  urgentUnreadMessageCount: mocks.urgent,
  findUserByUsername: mocks.user,
}));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mocks.owner }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mocks.patientAccess }));
vi.mock("@/lib/hr-contracts-attendance", () => ({
  listLeaveRequests: mocks.leaves, listLeaveBalances: mocks.balances,
  adjustLeaveBalance: vi.fn(), decideLeaveRequest: vi.fn(),
  HrWorkforceMutationError: Error,
}));

import { GET as getReport } from "@/app/api/hr/reports/route";
import { GET as getTasks, POST as createTask } from "@/app/api/tasks/route";
import { GET as getMessages, POST as sendMessage, PATCH as editMessage, DELETE as deleteMessage } from "@/app/api/messages/route";
import { GET as getLeave } from "@/app/api/hr/leaves/[id]/route";
import { GET as getBalances } from "@/app/api/hr/leaves/balances/route";

const req = (query: string) => new Request("http://localhost/" + query);
const synthetic = { userId: 12, username: "synthetic", role: "admin", expiresAt: 9999999999999 };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(synthetic);
  mocks.grant.mockResolvedValue(true);
  mocks.user.mockResolvedValue(null);
  mocks.owner.mockResolvedValue(null);
});

describe("live HR and communication governance", () => {
  it("returns attendance but omits salary and contracts when withheld", async () => {
    mocks.grant.mockImplementation(async (_s, key) => !["canManageHrPayroll", "canManageHrContracts"].includes(key));
    mocks.summary.mockResolvedValue({ staffSummary: {}, expiringContracts: [{ staffName: "private" }],
      attendanceExceptions: { date: "2026-12-25", latePunchesCount: 1 }, leaveSummary: {},
      payrollSummaryByCurrency: [{ totalNetDue: 999 }] });
    const response = await getReport();
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.attendanceExceptions.latePunchesCount).toBe(1);
    expect(payload).not.toHaveProperty("payrollSummaryByCurrency");
    expect(payload).not.toHaveProperty("expiringContracts");
    mocks.grant.mockResolvedValue(true);
    expect(await (await getReport()).json()).toHaveProperty("payrollSummaryByCurrency");
  });
  it("blocks the combined HR report when report permission is withdrawn", async () => {
    mocks.grant.mockImplementation(async (_s, key) => key !== "canViewOperationalReports");
    expect((await getReport()).status).toBe(403);
    expect(mocks.summary).not.toHaveBeenCalled();
  });
  it("does not let a revoked attendance grant expose leave detail or balances, even with directory rights", async () => {
    mocks.grant.mockImplementation(async (_s, key) => key !== "canManageHrAttendance");
    expect((await getLeave(req(""), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await getBalances(req("?staffId=1"))).status).toBe(403);
    expect(mocks.leaves).not.toHaveBeenCalled();
    expect(mocks.balances).not.toHaveBeenCalled();
  });
  it.each(["admin", "doctor", "reception"])("blocks direct task requests after withdrawal for %s; regrant restores reads", async (role) => {
    mocks.session.mockResolvedValue({ ...synthetic, role });
    mocks.grant.mockResolvedValue(false);
    expect((await getTasks(req(""))).status).toBe(403);
    expect((await createTask(req(""))).status).toBe(403);
    expect(mocks.listTasks).not.toHaveBeenCalled();
    mocks.grant.mockResolvedValue(true);
    mocks.listTasks.mockResolvedValue({ tasks: [], counts: {} });
    expect((await getTasks(req(""))).status).toBe(200);
  });
  it("blocks conversation listing and writes but retains access-refresh handshake with zero message counts", async () => {
    mocks.grant.mockResolvedValue(false);
    for (const query of ["?conversations=1", "?conversations=1&unread=1", "?broadcast=1", "?withUser=2", "?withPatient=3"]) {
      expect((await getMessages(req(query))).status).toBe(403);
    }
    for (const handler of [sendMessage, editMessage, deleteMessage]) expect((await handler(req(""))).status).toBe(403);
    const sync = await getMessages(req("?unread=1"));
    expect(sync.status).toBe(200);
    expect(await sync.json()).toEqual({ unread: 0, urgent: 0 });
    expect(mocks.unread).not.toHaveBeenCalled();
    expect(mocks.urgent).not.toHaveBeenCalled();
    expect(mocks.conversations).not.toHaveBeenCalled();
    mocks.grant.mockResolvedValue(true);
    mocks.conversations.mockResolvedValue({ staff: [], patients: [
      { patientId: 1, patientName: "permitted", unread: 0, urgentUnread: 0 },
      { patientId: 2, patientName: "private", phone: "private", lastBody: "private", unread: 1, urgentUnread: 0 },
    ] });
    mocks.patientAccess.mockImplementation(async (_s, id) => id === 1);
    mocks.unread.mockResolvedValue(1);
    mocks.urgent.mockResolvedValue(0);
    const listing = await getMessages(req("?conversations=1"));
    expect(listing.status).toBe(200);
    const payload = await listing.json();
    expect(payload.patients).toEqual([{ patientId: 1, patientName: "permitted", unread: 0, urgentUnread: 0 }]);
    expect(payload.unread).toBe(0);
    expect(mocks.conversations).toHaveBeenCalledOnce();
  });
});
