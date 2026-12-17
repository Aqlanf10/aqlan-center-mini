import { beforeEach, describe, expect, it, vi } from "vitest";

const witness = vi.hoisted(() => ({ session: vi.fn(), owner: vi.fn(), list: vi.fn(), precondition: vi.fn(), update: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/db", () => ({
  listUsers: witness.list, readDoctorPermissionsPrecondition: witness.precondition,
  updateUser: witness.update, recordAudit: witness.audit, readReceptionPermissionsPrecondition: vi.fn(),
  countActiveAdmins: vi.fn(), linkUserDoctor: vi.fn(), createStaffUser: vi.fn(), findUserByUsername: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: witness.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  resolveOwnerProofConfig: () => ({ kind: "configured" }),
  evaluateOwnerAuthorityForSession: witness.owner,
}));
import { PATCH } from "../app/api/users/[id]/route";
import { GET } from "../app/api/users/route";
import { doctorPermissionDraftDelta, doctorPermissionsDraftChanged } from "../lib/doctor-permissions-draft";
import { parseDoctorPermissions } from "../lib/doctor-permissions";
import { doctorPermissionRevision, type DoctorPermissionsAuthorityRow } from "../lib/doctor-permissions-revision";

const row: DoctorPermissionsAuthorityRow = {
  id: 28, role: "doctor", is_active: true, party_id: 17,
  permissions: '{"canViewAllAppointments":false,"canViewXrays":false,"future":{"ignored":true}}',
};
const revision = doctorPermissionRevision(row)!;
const card = { id: row.id, role: "doctor", isActive: true, username: "fixture-doctor",
  doctorPermissionsRevision: revision, permissions: parseDoctorPermissions(row.permissions) };
const edit = (body: object) => PATCH(new Request(`http://fixture.invalid/api/users/${row.id}`, {
  method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: String(row.id) }) });

describe("legacy doctor permission writer preconditions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    witness.session.mockResolvedValue({ userId: 83, username: "fixture-admin", role: "admin" });
    witness.owner.mockResolvedValue({ boundOwnerUserId: null, isVerifiedOwner: false, proofState: "unbound" });
    witness.list.mockResolvedValue([card]);
    witness.precondition.mockResolvedValue({ permissions: row.permissions, is_active: row.is_active, party_id: row.party_id });
    witness.update.mockResolvedValue(card);
    witness.audit.mockResolvedValue(undefined);
  });

  it("binds revisions to exact raw bytes, identity, role, activation and link, without default substitution", () => {
    expect(revision).toMatch(/^[a-f0-9]{64}$/);
    for (const difference of [{ permissions: row.permissions + " " }, { id: 29 }, { is_active: false }, { party_id: null }]) {
      expect(doctorPermissionRevision({ ...row, ...difference })).not.toBe(revision);
    }
    expect(doctorPermissionRevision({ ...row, role: "reception" })).toBeNull();
    expect(doctorPermissionRevision({ ...row, permissions: '{' })).toBeNull();
    expect(doctorPermissionRevision({ ...row, permissions: '{"appointmentScope":"all"}' })).toBeNull();
    expect(doctorPermissionRevision({ ...row, permissions: null })).not.toBe(doctorPermissionRevision({ ...row, permissions: "null" }));
  });

  it("serves only the opaque baseline through the already-authorized users read, private/no-store", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual([card]);
  });

  it("attributes profile-only updates to the authenticated actor without a permission revision or permission audit", async () => {
    const response = await edit({ displayName: "Synthetic fresh name" });
    expect(response.status).toBe(200);
    expect((await response.json()).doctorPermissionsRevision).toBe(revision);
    expect(witness.update).toHaveBeenCalledOnce();
    expect(witness.update).toHaveBeenCalledWith(row.id, { displayName: "Synthetic fresh name", profileAuditActorId: 83 }, { actor: "fixture-admin", actorRole: "admin", reason: null });
    expect(witness.precondition).not.toHaveBeenCalled(); expect(witness.audit).not.toHaveBeenCalled();
  });

  it.each([undefined, null, "stale", "b".repeat(64)])("refuses a full form or preset with a missing/old stamp (case %#)", async (doctorPermissionsRevision) => {
    const response = await edit({ displayName: "Not saved", doctorPermissionsRevision, permissions: { ...card.permissions, canViewAllAppointments: true, canViewXrays: true } });
    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(witness.precondition).not.toHaveBeenCalled();
    expect(witness.update).not.toHaveBeenCalled(); expect(witness.audit).not.toHaveBeenCalled();
  });

  it("applies the fresh doctor preset as an explicit effective delta, preserving absent and unchanged raw flags", async () => {
    const draft = { ...card.permissions, canViewAllAppointments: true, canViewPlans: false };
    expect(doctorPermissionsDraftChanged(card.permissions, draft)).toBe(true);
    expect(doctorPermissionsDraftChanged(card.permissions, { ...card.permissions })).toBe(false);
    const response = await edit({ doctorPermissionsRevision: revision, permissions: draft });
    expect(response.status).toBe(200);
    expect(witness.precondition).toHaveBeenCalledWith(row.id, revision);
    expect(witness.update).toHaveBeenCalledOnce();
    expect(witness.update).toHaveBeenCalledWith(row.id, {
      doctorPermissionsPrecondition: { permissions: row.permissions, is_active: true, party_id: 17 },
      doctorPermissionDelta: { canViewAllAppointments: true, canViewPlans: false },
      profileAuditActorId: 83,
    }, { actor: "fixture-admin", actorRole: "admin", reason: null });
    expect(witness.audit).not.toHaveBeenCalled(); // inside updateUser only
    expect(doctorPermissionDraftDelta(row.permissions, { canViewXrays: true, canUploadXrays: true })).toEqual({ canViewXrays: true });
  });

  it("does not materialize identical normalized grants, nor accept phantom keys", async () => {
    expect((await edit({ doctorPermissionsRevision: revision, permissions: card.permissions })).status).toBe(200);
    expect((await edit({ doctorPermissionsRevision: revision, permissions: { canBookEverything: true } })).status).toBe(400);
    expect(witness.update).not.toHaveBeenCalled(); expect(witness.audit).not.toHaveBeenCalled();
  });

  it("retains drafted financial scope when editing its legacy implicit revenue flags", () => {
    expect(doctorPermissionDraftDelta(null, { canViewClinicRevenue: true, financialScope: "own_commissions_only" }))
      .toEqual({ canViewClinicRevenue: true, financialScope: "own_commissions_only" });
    expect(doctorPermissionDraftDelta('{"canViewClinicRevenue":true}', { canViewClinicRevenue: false, financialScope: "clinic_and_own" }))
      .toEqual({ canViewClinicRevenue: false, financialScope: "clinic_and_own" });
  });

  it("refuses a race after the fresh read, with no permission audit or secondary write", async () => {
    witness.update.mockResolvedValueOnce(null);
    expect((await edit({ doctorPermissionsRevision: revision, permissions: { canViewXrays: true } })).status).toBe(409);
    expect(witness.update).toHaveBeenCalledOnce(); expect(witness.audit).not.toHaveBeenCalled();
    witness.update.mockClear(); witness.precondition.mockResolvedValueOnce(null);
    expect((await edit({ doctorPermissionsRevision: revision, permissions: { canViewXrays: true } })).status).toBe(409);
    expect(witness.update).not.toHaveBeenCalled();
  });

  it("keeps non-admin and protected owner admission rules in place", async () => {
    witness.session.mockResolvedValueOnce({ userId: 83, username: "fixture-user", role: "doctor" });
    const patch = { doctorPermissionsRevision: revision, permissions: { canViewXrays: true } };
    expect((await edit(patch)).status).toBe(403);
    witness.owner.mockResolvedValueOnce({ boundOwnerUserId: row.id, isVerifiedOwner: false, proofState: "bound" });
    expect((await edit(patch)).status).toBe(403);
    witness.owner.mockResolvedValueOnce({ boundOwnerUserId: null, isVerifiedOwner: false, proofState: "unreachable" });
    expect((await edit(patch)).status).toBe(503);
    expect(witness.update).not.toHaveBeenCalled(); expect(witness.precondition).not.toHaveBeenCalled();
  });

  it("keeps explicit role-only transition separate and cannot use a stale doctor snapshot to restore a role", async () => {
    witness.owner.mockResolvedValue({ boundOwnerUserId: 83, isVerifiedOwner: true, proofState: "bound" });
    expect((await edit({ role: "assistant", permissions: card.permissions, doctorPermissionsRevision: revision })).status).toBe(409);
    expect(witness.update).not.toHaveBeenCalled();
    witness.list.mockResolvedValue([{ ...card, role: "assistant", doctorPermissionsRevision: undefined }]);
    expect((await edit({ role: "doctor", permissions: card.permissions, doctorPermissionsRevision: revision })).status).toBe(409);
    expect((await edit({ role: "doctor", permissions: card.permissions })).status).toBe(409);
    expect(witness.update).not.toHaveBeenCalled();
    expect((await edit({ role: "doctor" })).status).toBe(200);
    expect(witness.update).toHaveBeenCalledOnce();
    expect(witness.update).toHaveBeenCalledWith(row.id, { role: "doctor", profileAuditActorId: 83 }, { actor: "fixture-admin", actorRole: "admin", reason: null });
  });
});
