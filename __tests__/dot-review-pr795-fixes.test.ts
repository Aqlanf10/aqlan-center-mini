import { beforeEach, describe, expect, it, vi } from "vitest";
import { doctorPermissionDraftDelta } from "../lib/doctor-permissions-draft";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  evaluateOwnerAuthorityForSession: vi.fn(),
  hasLiveReceptionPermission: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
  listUsers: vi.fn(),
  readReceptionPermissionsPrecondition: vi.fn(),
  readDoctorPermissionsPrecondition: vi.fn(),
  updateUser: vi.fn(),
  findUserByUsername: vi.fn(),
  unreadMessageCount: vi.fn(),
  urgentUnreadMessageCount: vi.fn(),
  getOpenShift: vi.fn(),
  canAccessPatient: vi.fn(),
  readPatientAppointments: vi.fn(),
  listPatientPlannedVisits: vi.fn(),
  poolQuery: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: mocks.evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig: () => ({ kind: "unconfigured" }),
}));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: mocks.hasLiveReceptionPermission,
  receptionPermissionDenied: (key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
}));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.hasLiveStaffRolePermission,
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
}));
vi.mock("@/lib/patient-access", () => ({
  canAccessPatient: mocks.canAccessPatient,
  canViewPatientMoney: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/patient-appointments-reader", () => ({
  readPatientAppointments: mocks.readPatientAppointments,
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  listUsers: mocks.listUsers,
  countActiveAdmins: vi.fn().mockResolvedValue(2),
  linkUserDoctor: vi.fn(),
  readReceptionPermissionsPrecondition: mocks.readReceptionPermissionsPrecondition,
  readDoctorPermissionsPrecondition: mocks.readDoctorPermissionsPrecondition,
  recordAudit: vi.fn().mockResolvedValue(undefined),
  updateUser: mocks.updateUser,
  findUserByUsername: mocks.findUserByUsername,
  unreadMessageCount: mocks.unreadMessageCount,
  urgentUnreadMessageCount: mocks.urgentUnreadMessageCount,
  broadcastMessages: vi.fn(),
  deleteStaffMessage: vi.fn(),
  directMessages: vi.fn(),
  editStaffMessage: vi.fn(),
  getPatient: vi.fn(),
  getStaffUserById: vi.fn(),
  insertMessage: vi.fn(),
  markConversationRead: vi.fn(),
  patientThreadMessages: vi.fn(),
  staffConversationList: vi.fn(),
  getOpenShift: mocks.getOpenShift,
  asPaymentLikes: vi.fn().mockReturnValue([]),
  closeShift: vi.fn(),
  listShiftExpenses: vi.fn().mockResolvedValue([]),
  listShiftPayments: vi.fn().mockResolvedValue([]),
  listShifts: vi.fn().mockResolvedValue([]),
  openShift: vi.fn(),
  shiftDrawerBreakdown: vi.fn(),
  listPatientPlannedVisits: mocks.listPatientPlannedVisits,
  getPool: () => ({ query: mocks.poolQuery }),
}));

import { PATCH as patchUser } from "../app/api/users/[id]/route";
import { GET as getMessages } from "../app/api/messages/route";
import { GET as getShifts } from "../app/api/shifts/route";
import { patientAppointmentsResponse } from "../lib/patient-appointments-response";
import { receptionRead } from "../app/api/patients/[id]/reception-read";

const ownerSession = { userId: 1, username: "owner", role: "admin" as const, expiresAt: Date.now() + 60_000 };
const recSession = { userId: 5, username: "syn_rec_a", role: "reception" as const, expiresAt: Date.now() + 60_000 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
    isVerifiedOwner: true,
    boundOwnerUserId: 1,
    proofState: "verified",
    authorizationFingerprint: "fp-owner",
    bindingVersionHash: "bh-1",
  });
  mocks.hasLiveReceptionPermission.mockResolvedValue(true);
  mocks.hasLiveStaffRolePermission.mockResolvedValue(true);
  mocks.canAccessPatient.mockResolvedValue(true);
});

describe("Dot review #1: preserve moduleVisibility & block legacy overwrites", () => {
  it("doctorPermissionDraftDelta ignores moduleVisibility instead of failing with null", () => {
    const persisted = JSON.stringify({
      canViewPatientPayments: false,
      moduleVisibility: { inventory: false, hr: false },
    });
    const delta = doctorPermissionDraftDelta(persisted, {
      canViewPatientPayments: true,
      moduleVisibility: { inventory: true, hr: true },
    });
    expect(delta).not.toBeNull();
    expect(delta).toEqual({ canViewPatientPayments: true });
    expect(Object.hasOwn(delta ?? {}, "moduleVisibility")).toBe(false);
  });

  it("PATCH /api/users/[id] rejects any payload attempting to write permissions.moduleVisibility with 403", async () => {
    mocks.requireSession.mockResolvedValue(ownerSession);
    mocks.listUsers.mockResolvedValue([
      {
        id: 5,
        username: "syn_rec_a",
        displayName: "استقبال أ",
        role: "reception",
        isActive: true,
        permissions: {},
        receptionPermissionRevision: "a".repeat(64),
      },
    ]);

    const res = await patchUser(
      new Request("http://t.invalid/api/users/5", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          receptionPermissionRevision: "a".repeat(64),
          permissions: { canViewLabOrders: false, moduleVisibility: { reports: true } },
        }),
      }),
      { params: Promise.resolve({ id: "5" }) },
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });

  it("PATCH /api/users/[id] preserves existing moduleVisibility when editing another reception permission", async () => {
    const rev = "b".repeat(64);
    mocks.requireSession.mockResolvedValue(ownerSession);
    mocks.listUsers.mockResolvedValue([
      {
        id: 5,
        username: "syn_rec_a",
        displayName: "استقبال أ",
        role: "reception",
        isActive: true,
        permissions: {},
        receptionPermissionRevision: rev,
      },
    ]);
    mocks.readReceptionPermissionsPrecondition.mockResolvedValue({
      is_active: true,
      permissions: JSON.stringify({
        canViewPatients: true,
        moduleVisibility: { inventory: false, reports: false },
      }),
    });
    mocks.updateUser.mockResolvedValue({
      id: 5,
      username: "syn_rec_a",
      displayName: "استقبال أ",
      role: "reception",
      isActive: true,
      permissions: { canViewPatients: true, canUseAiChat: false, moduleVisibility: { inventory: false, reports: false } },
    });

    const res = await patchUser(
      new Request("http://t.invalid/api/users/5", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          receptionPermissionRevision: rev,
          permissions: { canUseAiChat: false },
        }),
      }),
      { params: Promise.resolve({ id: "5" }) },
    );

    expect(res.status).toBe(200);
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    const updateArg = mocks.updateUser.mock.calls[0][1];
    expect(updateArg.permissions.canUseAiChat).toBe(false);
    expect(updateArg.permissions.moduleVisibility).toEqual({ inventory: false, reports: false });
  });
});

describe("Dot review #2: live automatic session permission sync via /api/messages?unread=1", () => {
  it("returns live sessionAccess (effectivePermissions + moduleVisibility) with no-store headers", async () => {
    mocks.requireSession.mockResolvedValue(recSession);
    mocks.unreadMessageCount.mockResolvedValue(2);
    mocks.urgentUnreadMessageCount.mockResolvedValue(1);
    mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({ isVerifiedOwner: false });
    mocks.findUserByUsername.mockResolvedValue({
      id: 5,
      username: "syn_rec_a",
      displayName: "استقبال أ",
      role: "reception",
      isActive: true,
      partyId: null,
      permissions: {
        canCollectPayments: true,
        canViewAppointments: false,
        moduleVisibility: { inventory: false, lab: false },
      },
    });

    const res = await getMessages(new Request("http://t.invalid/api/messages?unread=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.unread).toBe(2);
    expect(body.urgent).toBe(1);
    expect(body.sessionAccess.effectivePermissions.canCollectPayments).toBe(true);
    expect(body.sessionAccess.effectivePermissions.canViewAppointments).toBe(false);
    expect(body.sessionAccess.moduleVisibility.inventory).toBe(false);
    expect(body.sessionAccess.moduleVisibility.lab).toBe(false);
    expect(body.sessionAccess.moduleVisibility.patients).toBe(true);
  });

  it("omits sessionAccess when the staff account was deactivated mid-session", async () => {
    mocks.requireSession.mockResolvedValue(recSession);
    mocks.unreadMessageCount.mockResolvedValue(0);
    mocks.urgentUnreadMessageCount.mockResolvedValue(0);
    mocks.findUserByUsername.mockResolvedValue({
      id: 5,
      username: "syn_rec_a",
      displayName: "استقبال أ",
      role: "reception",
      isActive: false,
      partyId: null,
      permissions: {},
    });

    const res = await getMessages(new Request("http://t.invalid/api/messages?unread=1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sessionAccess).toBeUndefined();
  });
});

describe("Dot review #3: reception appointment, shift, and booking projections enforce live permissions", () => {
  it("denies patient appointments projection when canViewAppointments is revoked and disables canRemind when canEditAppointments is revoked", async () => {
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key !== "canViewAppointments");
    const denied = await patientAppointmentsResponse(
      new Request("http://t.invalid/api/patients/10?projection=appointments&view=upcoming"),
      recSession,
      "10",
    );
    expect(denied.status).toBe(403);

    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key !== "canEditAppointments");
    mocks.readPatientAppointments.mockResolvedValue({
      today: "2026-12-23",
      nextCursor: null,
      appointments: [],
    });
    const allowedNoEdit = await patientAppointmentsResponse(
      new Request("http://t.invalid/api/patients/10?projection=appointments&view=upcoming"),
      recSession,
      "10",
    );
    expect(allowedNoEdit.status).toBe(200);
    const payload = await allowedNoEdit.json();
    expect(payload.canRemind).toBe(false);
  });

  it("GET /api/shifts denies reception when both canOperateShift and canCollectPayments are revoked, and allows when either is granted", async () => {
    mocks.requireSession.mockResolvedValue(recSession);
    mocks.hasLiveReceptionPermission.mockResolvedValue(false);
    const denied = await getShifts();
    expect(denied.status).toBe(403);

    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key === "canCollectPayments");
    mocks.getOpenShift.mockResolvedValue({ id: 42 });
    const allowed = await getShifts();
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ open: { id: 42 } });
  });

  it("reception-booking returns openVisitId without leaking plannedVisits when canViewAppointments is revoked while canViewVisits is granted", async () => {
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) =>
      key === "canViewPatients" || key === "canViewVisits",
    );
    mocks.poolQuery.mockResolvedValue({ rows: [{ openVisitId: null }] });
    mocks.listPatientPlannedVisits.mockResolvedValue([{ id: 99 }]);

    const res = await receptionRead(
      new Request("http://t.invalid/api/patients/10?projection=reception-booking"),
      recSession,
      "10",
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.plannedVisits).toEqual([]);
    expect(mocks.listPatientPlannedVisits).not.toHaveBeenCalled();

    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key === "canViewPatients");
    const denied = await receptionRead(
      new Request("http://t.invalid/api/patients/10?projection=reception-booking"),
      recSession,
      "10",
    );
    expect(denied.status).toBe(403);
  });
});
