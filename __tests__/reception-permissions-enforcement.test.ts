import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: null as { userId: number; username: string; role: string; expiresAt: number } | null,
  findUser: vi.fn(),
  owner: vi.fn(),
  getPool: vi.fn(),
  listUsers: vi.fn(),
  readPrecondition: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: async () => state.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: state.owner,
  resolveOwnerProofConfig: () => ({ kind: "unconfigured" }),
}));
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("../lib/db")>("../lib/db");
  return {
    ...actual,
    ensureSchema: vi.fn(async () => {}),
    findUserByUsername: state.findUser,
    browsePatients: vi.fn(async () => ({ items: [], total: 0 })),
    listAppointments: vi.fn(async () => []),
    listVisits: vi.fn(async () => []),
    listPlans: vi.fn(async () => []),
    listLabOrders: vi.fn(async () => []),
    listInvoices: vi.fn(async () => []),
    listInventoryItems: vi.fn(async () => []),
    inventoryAlerts: vi.fn(async () => []),
    inventoryStockOverview: vi.fn(async () => ({ items: [], alerts: { lowItems: [], expired: [], soon: [] } })),
    listAttendanceForRange: vi.fn(async () => []),
    getOpenShift: vi.fn(async () => null),
    readStoredSettings: vi.fn(async () => new Map()),
    getPool: () => state.getPool(),
    listUsers: state.listUsers,
    readReceptionPermissionsPrecondition: state.readPrecondition,
  };
});

import { hasLiveReceptionPermission } from "../lib/reception-permissions-server";
import { canAccessPatient, canViewPatientMoney } from "../lib/patient-access";
import { GET as patientsGet, POST as patientsPost } from "../app/api/patients/route";
import { GET as appointmentsGet, POST as appointmentsPost } from "../app/api/appointments/route";
import { GET as visitsGet, POST as visitsPost } from "../app/api/visits/route";
import { GET as plansGet } from "../app/api/plans/route";
import { GET as labGet, POST as labPost } from "../app/api/lab/route";
import { GET as invoicesGet, POST as invoicesPost } from "../app/api/invoices/route";
import { POST as shiftsPost, PATCH as shiftsPatch } from "../app/api/shifts/route";
import { GET as reportGet } from "../app/api/report/route";
import { GET as inventoryGet, POST as inventoryPost } from "../app/api/inventory/route";
import { GET as hrDirectoryGet } from "../app/api/hr/directory/route";
import { GET as hrAttendanceGet } from "../app/api/hr/attendance/route";
import { GET as settingsGet } from "../app/api/settings/route";
import { PATCH as usersPatch } from "../app/api/users/[id]/route";

describe("reception permissions server enforcement", () => {
  const receptionUser = {
    id: 10,
    username: "desk.synthetic",
    displayName: "استقبال تجريبي",
    role: "reception" as const,
    isActive: true,
    permissions: {} as Record<string, boolean>,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    state.session = {
      userId: 10,
      username: "desk.synthetic",
      role: "reception",
      expiresAt: Date.now() + 60_000,
    };
    receptionUser.isActive = true;
    receptionUser.permissions = {};
    state.findUser.mockImplementation(async () => ({ ...receptionUser }));
    state.owner.mockResolvedValue({ isVerifiedOwner: true, boundOwnerUserId: 1, authorizationFingerprint: "fp" });
  });

  it("fails closed when reception user is missing, inactive, mismatched, or DB read throws", async () => {
    expect(await hasLiveReceptionPermission(state.session as never, "canViewPatients")).toBe(true);

    receptionUser.permissions = { canViewPatients: false };
    expect(await hasLiveReceptionPermission(state.session as never, "canViewPatients")).toBe(false);

    receptionUser.permissions = {};
    receptionUser.isActive = false;
    expect(await hasLiveReceptionPermission(state.session as never, "canViewPatients")).toBe(false);

    receptionUser.isActive = true;
    state.session!.userId = 999;
    expect(await hasLiveReceptionPermission(state.session as never, "canViewPatients")).toBe(false);

    state.session!.userId = 10;
    state.findUser.mockRejectedValueOnce(new Error("db offline"));
    expect(await hasLiveReceptionPermission(state.session as never, "canViewPatients")).toBe(false);
  });

  it("blocks clinical x-rays even if stored flag is true, and respects canUploadXrays & canViewPatientPayments", async () => {
    receptionUser.permissions = { canViewXrays: true, canUploadXrays: false, canViewPatientPayments: false };
    expect(await canAccessPatient(state.session as never, 1, "canViewXrays")).toBe(false);
    expect(await canAccessPatient(state.session as never, 1, "canUploadXrays")).toBe(false);
    expect(await canViewPatientMoney(state.session as never, 1)).toBe(false);

    receptionUser.permissions = { canUploadXrays: true, canViewPatientPayments: true };
    expect(await canAccessPatient(state.session as never, 1, "canUploadXrays")).toBe(true);
    expect(await canViewPatientMoney(state.session as never, 1)).toBe(true);
  });

  it("denies newly guarded Reception route handlers with 403 immediately when permission is revoked", async () => {
    receptionUser.permissions = {
      canViewPatients: false,
      canAddPatient: false,
      canViewAppointments: false,
      canCreateAppointments: false,
      canViewVisits: false,
      canCreateVisits: false,
      canViewPlans: false,
      canViewLabOrders: false,
      canCreateLabOrders: false,
      canViewInvoices: false,
      canCreateInvoices: false,
      canOperateShift: false,
      canViewOperationalReports: false,
      canViewInventory: false,
      canManageInventory: false,
      canViewHrDirectory: false,
      canManageHrAttendance: false,
      canViewSettings: false,
    };

    const jsonReq = (url: string, method = "GET") =>
      new Request(url, method === "GET" ? { method } : { method, headers: { "Content-Type": "application/json" }, body: "{}" });

    expect((await patientsGet(jsonReq("http://localhost/api/patients"))).status).toBe(403);
    expect((await patientsPost(jsonReq("http://localhost/api/patients", "POST"))).status).toBe(403);
    expect((await appointmentsGet(jsonReq("http://localhost/api/appointments"))).status).toBe(403);
    expect((await appointmentsPost(jsonReq("http://localhost/api/appointments", "POST"))).status).toBe(403);
    expect((await visitsGet(jsonReq("http://localhost/api/visits"))).status).toBe(403);
    expect((await visitsPost(jsonReq("http://localhost/api/visits", "POST"))).status).toBe(403);
    expect((await plansGet(jsonReq("http://localhost/api/plans"))).status).toBe(403);
    expect((await labGet(jsonReq("http://localhost/api/lab"))).status).toBe(403);
    expect((await labPost(jsonReq("http://localhost/api/lab", "POST"))).status).toBe(403);
    expect((await invoicesGet(jsonReq("http://localhost/api/invoices"))).status).toBe(403);
    expect((await invoicesPost(jsonReq("http://localhost/api/invoices", "POST"))).status).toBe(403);
    expect((await shiftsPost(jsonReq("http://localhost/api/shifts", "POST"))).status).toBe(403);
    expect((await shiftsPatch(jsonReq("http://localhost/api/shifts", "PATCH"))).status).toBe(403);
    expect((await reportGet(jsonReq("http://localhost/api/report?type=daily"))).status).toBe(403);
    expect((await inventoryGet()).status).toBe(403);
    expect((await inventoryPost(jsonReq("http://localhost/api/inventory", "POST"))).status).toBe(403);
    expect((await hrDirectoryGet()).status).toBe(403);
    expect((await hrAttendanceGet(jsonReq("http://localhost/api/hr/attendance"))).status).toBe(403);
    expect((await settingsGet(new Request("http://synthetic.invalid/api/settings"))).status).toBe(403);
  });

  it("refuses legacy /api/users/[id] mutations for central-only Reception permissions with 403", async () => {
    state.session = { userId: 1, username: "owner.synthetic", role: "admin", expiresAt: Date.now() + 60_000 };
    const { receptionPermissionRevision } = await import("../lib/reception-permissions-revision");
    const row = { id: 10, role: "reception", is_active: true, permissions: "{}" };
    const rev = receptionPermissionRevision(row)!;

    state.listUsers.mockResolvedValue([
      {
        id: 10,
        username: "desk.synthetic",
        displayName: "استقبال",
        role: "reception",
        isActive: true,
        permissions: {},
        partyId: null,
        receptionPermissionRevision: rev,
      },
    ]);
    state.readPrecondition.mockResolvedValue({
      id: 10,
      role: "reception",
      is_active: true,
      permissions: "{}",
      revision: rev,
    });

    const req = new Request("http://localhost/api/users/10", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        receptionPermissionRevision: rev,
        permissions: {
          canCollectPayments: false,
          canPrintOwnReceipts: false,
          canUseAiChat: false,
          canCancelMistakenInvoices: false,
          canViewInventory: true,
        },
      }),
    });
    const res = await usersPatch(req, { params: Promise.resolve({ id: "10" }) });
    expect(res.status).toBe(403);
  });
});
