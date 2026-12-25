import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), update: vi.fn(), audit: vi.fn(), create: vi.fn(), find: vi.fn(), doctorPrecondition: vi.fn(), owner: vi.fn(), hasRoleGrant: vi.fn() }));
vi.mock("@/lib/db", () => ({
  listUsers: mocks.list, updateUser: mocks.update, recordAudit: mocks.audit,
  createStaffUser: mocks.create, findUserByUsername: mocks.find,
  readReceptionPermissionsPrecondition: vi.fn(), readDoctorPermissionsPrecondition: mocks.doctorPrecondition, countActiveAdmins: vi.fn(), linkUserDoctor: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: 1, username: "synthetic-owner", role: "admin" }),
}));
vi.mock("@/lib/owner-proof-runtime", () => ({
  resolveOwnerProofConfig: () => ({ kind: "configured" }),
  evaluateOwnerAuthorityForSession: mocks.owner,
}));

vi.mock("@/lib/staff-role-permissions-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/staff-role-permissions-server")>(),
  hasLiveStaffRolePermission: mocks.hasRoleGrant,
}));

import { PATCH } from "@/app/api/users/[id]/route";
import { POST } from "@/app/api/users/route";
import { DEFAULT_DOCTOR_PERMISSIONS } from "@/lib/doctor-permissions";

function edit(body: object) {
  return PATCH(new Request("http://localhost/api/users/2", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: "2" }) });
}

function create(role: string, permissions?: object) {
  return POST(new Request("http://localhost/api/users", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "synthetic_staff", displayName: "Synthetic staff",
      password: "Synthetic#Pass1", role, permissions }),
  }));
}

describe("Staff finance permissions have one editor", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.owner.mockResolvedValue({ boundOwnerUserId: 1, isVerifiedOwner: true });
    mocks.hasRoleGrant.mockResolvedValue(true);
    mocks.list.mockResolvedValue([{ id: 2, username: "synthetic-staff", role: "cashier", isActive: true }]);
    mocks.update.mockResolvedValue({ id: 2, username: "synthetic-staff", role: "cashier", isActive: true });
  });

  it("saves ordinary account details without rewriting permissions", async () => {
    expect((await edit({ displayName: "Synthetic staff" })).status).toBe(200);
    const [, write] = mocks.update.mock.calls[0];
    expect(write).not.toHaveProperty("permissions");
  });

  it("directs an old finance form to the dedicated editor rather than rewriting grants", async () => {
    expect((await edit({ permissions: { financeAccess: { collectPayments: false } } })).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(["cashier", "doctor"])("keeps custom finance controls out of %s creation", async (role) => {
    expect((await create(role, { financeAccess: { collectPayments: false } })).status).toBe(409);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("leaves creating a default cashier account available", async () => {
    mocks.find.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: 2, role: "cashier", username: "synthetic_staff" });
    expect((await create("cashier")).status).toBe(201);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({ role: "cashier", permissions: undefined });
  });

  it("accepts the exact default doctor permission payload emitted by the account form", async () => {
    mocks.find.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: 2, role: "doctor", username: "synthetic_staff" });
    expect((await create("doctor", DEFAULT_DOCTOR_PERMISSIONS)).status).toBe(201);
    expect(mocks.create.mock.calls[0][0]).toMatchObject({
      role: "doctor",
      permissions: DEFAULT_DOCTOR_PERMISSIONS,
    });
  });

  it("still rejects reception-only grants sent during doctor or reception creation", async () => {
    expect((await create("doctor", { ...DEFAULT_DOCTOR_PERMISSIONS, canCreateAppointments: true })).status).toBe(403);
    expect((await create("reception", { canAddPatient: true })).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("does not let a delegated admin expand a doctor's shared sensitive grants", async () => {
    mocks.owner.mockResolvedValue({ boundOwnerUserId: 99, isVerifiedOwner: false, proofState: "bound" });
    expect((await create("doctor", { ...DEFAULT_DOCTOR_PERMISSIONS, canOverrideCapacity: true })).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.find.mockResolvedValue(null);
    mocks.create.mockResolvedValue({ id: 2, role: "doctor", username: "synthetic_staff" });
    expect((await create("doctor", DEFAULT_DOCTOR_PERMISSIONS)).status).toBe(201);
    mocks.create.mockClear();
    mocks.hasRoleGrant.mockResolvedValue(false);
    expect((await create("doctor", DEFAULT_DOCTOR_PERMISSIONS)).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("keeps an explicit role transition separate from grant edits", async () => {
    mocks.list.mockResolvedValue([{ id: 2, username: "synthetic-staff", role: "doctor", isActive: true }]);
    expect((await edit({ role: "accountant", permissions: {} })).status).toBe(409);
    expect(mocks.update).not.toHaveBeenCalled();
    expect((await edit({ role: "accountant" })).status).toBe(200);
  });

  it("treats an uncommitted ordinary permission update after a role change as a conflict", async () => {
    const revision = "a".repeat(64);
    const precondition = { is_active: true, party_id: 7, permissions: null };
    mocks.list.mockResolvedValue([{ id: 2, username: "synthetic-staff", role: "doctor", isActive: true, doctorPermissionsRevision: revision }]);
    mocks.doctorPrecondition.mockResolvedValue(precondition);
    mocks.update.mockResolvedValue(null);
    expect((await edit({ doctorPermissionsRevision: revision, permissions: { canEditPatient: false } })).status).toBe(409);
    expect(mocks.update.mock.calls[0][1]).toMatchObject({ doctorPermissionsPrecondition: precondition, doctorPermissionDelta: { canEditPatient: false } });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
