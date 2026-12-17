import { beforeEach, expect, it, vi } from "vitest";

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

  beforeEach(() => {
    vi.resetAllMocks();
    witness.session.mockResolvedValue({ userId: 83, username: "fixture-admin", role: "admin" });
    witness.owner.mockResolvedValue({ boundOwnerUserId: null, isVerifiedOwner: false, proofState: "unbound" });
    witness.list.mockResolvedValue([card]);
    witness.precondition.mockResolvedValue({ permissions: row.permissions, is_active: row.is_active, party_id: row.party_id });
    witness.update.mockResolvedValue(card);
    witness.audit.mockResolvedValue(undefined);
  });

it.each([false,true])("preserves existing admin/verified-owner authority, selects atomic audit, and never writes a second event (%s)", async (owner) => {
  witness.owner.mockResolvedValue({boundOwnerUserId:owner?83:null,isVerifiedOwner:owner,proofState:owner?"verified":"unbound"});
  const response=await edit({doctorPermissionsRevision:revision,permissions:{canViewAllAppointments:true}});
  expect(response.status).toBe(200);expect(await response.json()).toEqual(card);
  expect(witness.update).toHaveBeenCalledOnce();
  expect(witness.update).toHaveBeenCalledWith(row.id, {
    atomicDoctorPermissionAudit: true,
    doctorPermissionsPrecondition: { permissions: row.permissions, is_active: true, party_id: 17 },
    doctorPermissionDelta: { canViewAllAppointments: true },
    profileAuditActorId: 83,
  }, { actor: "fixture-admin", actorRole: "admin", reason: null });
  expect(witness.audit).not.toHaveBeenCalled();
});
it("keeps an unchanged draft silent",async()=>{
  expect((await edit({doctorPermissionsRevision:revision,permissions:{canViewAllAppointments:false}})).status).toBe(200);
  expect(witness.update).not.toHaveBeenCalled();expect(witness.audit).not.toHaveBeenCalled();
});
it("keeps the generic event for a mixed update inside the writer",async()=>{
  expect((await edit({displayName:"Synthetic profile",doctorPermissionsRevision:revision,permissions:{canViewAllAppointments:true}})).status).toBe(200);
  expect(witness.update).toHaveBeenCalledOnce();
  expect(witness.update).toHaveBeenCalledWith(row.id, {
    displayName: "Synthetic profile",
    doctorPermissionsPrecondition: { permissions: row.permissions, is_active: true, party_id: 17 },
    doctorPermissionDelta: { canViewAllAppointments: true },
    profileAuditActorId: 83,
  }, { actor: "fixture-admin", actorRole: "admin", reason: null });
  expect(witness.audit).not.toHaveBeenCalled();
});
it("does not use outside-transaction fallback when the covered writer throws",async()=>{
  witness.update.mockRejectedValue(new Error("synthetic transaction failure"));
  expect((await edit({doctorPermissionsRevision:revision,permissions:{canViewAllAppointments:true}})).status).toBe(500);
  expect(witness.audit).not.toHaveBeenCalled();
});
it("labels a no-op honestly without calling either writer",async()=>{
  const result = await edit({doctorPermissionsRevision:revision,permissions:{canViewAllAppointments:false}});
  expect(result.headers.get("X-Doctor-Permission-Audit")).toBe("unchanged");
  expect(witness.update).not.toHaveBeenCalled();
  expect(witness.audit).not.toHaveBeenCalled();
});
it("requires a fresh verified binding and fingerprint on the transaction client",async()=>{
  const authority = {isVerifiedOwner:true,boundOwnerUserId:83,authorizationFingerprint:"a",bindingVersionHash:"v1"};
  witness.owner.mockResolvedValue(authority);
  const client = {};
  witness.update.mockImplementationOnce(async (_id,input)=>{
    expect(await input.emergencyReview.verify(client)).toBe(true);
    expect(witness.owner).toHaveBeenLastCalledWith({userId:83,username:"fixture-admin",role:"admin"},client);
    for (const change of [{isVerifiedOwner:false},{boundOwnerUserId:18},{authorizationFingerprint:"b"},{bindingVersionHash:"v2"}]) {
      witness.owner.mockResolvedValueOnce({...authority,...change});
      expect(await input.emergencyReview.verify(client)).toBe(false);
    }
    return card;
  });
  expect((await edit({doctorPermissionsRevision:revision,permissions:{canAddPatient:false}})).status).toBe(200);
  expect(witness.update).toHaveBeenCalledOnce();
});
it.each([{displayName:"Synthetic"},{permissions:{canAddPatient:false,canViewXrays:true}},
  {permissions:{canAddPatient:false,canViewXrays:false}}, {reason:"profile"}])("excludes extra fields, mixed and normalized forms from emergency selection %j",async(extra)=>{
  witness.owner.mockResolvedValue({isVerifiedOwner:true,boundOwnerUserId:83,authorizationFingerprint:"a",bindingVersionHash:"v1"});
  expect((await edit({doctorPermissionsRevision:revision,permissions:{canAddPatient:false},...extra})).status).toBe(200);
  expect(witness.update.mock.calls[0][1]).not.toHaveProperty("emergencyReview");
  expect(witness.audit).not.toHaveBeenCalled();
});
