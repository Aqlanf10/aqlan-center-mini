import { beforeEach, describe, expect, it, vi } from "vitest";
import { doctorPermissionRevision } from "@/lib/doctor-permissions-revision";

const m = vi.hoisted(() => ({
  session: vi.fn(), owner: vi.fn(), query: vi.fn(), tx: vi.fn(), audit: vi.fn(),
  inspect: vi.fn(), release: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: m.owner }));
vi.mock("@/lib/db", () => ({
  getPool: () => ({ query: m.query, connect: async () => ({ query: m.tx, release: m.release }) }),
  insertAuditRow: m.audit, usesSharedLocalDatabaseConnection: () => false,
}));
vi.mock("@/lib/patient-numbering", () => ({ inspectPatientNumberingReadiness: m.inspect }));
import { GET as readiness } from "../app/api/staff-access/readiness/route";
import { GET as intake, PATCH as edit } from "../app/api/staff-access/[id]/doctor-intake/route";

const owner = { isVerifiedOwner: true, boundOwnerUserId: 8, authorizationFingerprint: "verified" };
const actorRow = { id: 8, role: "admin", is_active: true, party_id: null, permissions: null };
const doctor = { id: 7, role: "doctor", is_active: true, party_id: 31, permissions: '{"canAddPatient":true,"canViewXrays":false,"unknown":{"keep":true}}' };
let row = doctor;
const url = "http://localhost/api/staff-access/7/doctor-intake";
const ctx = () => ({ params: Promise.resolve({ id: "7" }) });
const patch = (extras: object = {}) => new Request(url, {
  method: "PATCH", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ revision: doctorPermissionRevision(doctor), canAddPatient: false, reason: "تجربة محلية", ...extras }),
});
beforeEach(() => {
  vi.resetAllMocks();
  row = doctor;
  m.session.mockResolvedValue({ userId: 8, username: "owner-fixture", role: "admin" });
  m.owner.mockResolvedValue(owner);
  m.query.mockImplementation(async () => ({ rows: [row] }));
  m.tx.mockImplementation(async (q: string, values: unknown[]) => ({
    rows: q.startsWith("SELECT") ? [actorRow, row] : q.startsWith("UPDATE") ? [{ ...row, permissions: values[1] }] : [],
  }));
});

describe("Mini Studio governance controls", () => {
  it("authenticates before probing and does not expose numbering previews or identifiers", async () => {
    m.owner.mockResolvedValueOnce({ ...owner, boundOwnerUserId: 11 });
    expect((await readiness()).status).toBe(403);
    expect(m.inspect).not.toHaveBeenCalled();
    m.inspect.mockResolvedValueOnce({ ready: true, snapshot: { prefix: "TEST", nextSuggested: 42, lineageId: "private" } });
    const result = await readiness();
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(await result.json()).toEqual({ checkedAt: expect.any(String), owner: "verified", numbering: { state: "verified" }, release: "not-certified" });
    m.inspect.mockResolvedValueOnce({ ready: false, code: "old_writer_fence_missing", message: "الترقيم مقفل." });
    expect((await (await readiness()).json()).numbering).toEqual({ state: "locked", reason: "الترقيم مقفل." });
  });

  it("edits only the selected doctor's admission flag, and audits it atomically", async () => {
    const g = await intake(new Request(url), ctx());
    expect(await g.json()).toEqual({ staff: { id: 7, revision: doctorPermissionRevision(doctor), canAddPatient: true } });
    const response = await edit(patch(), ctx());
    expect(response.status).toBe(200);
    const updated = m.tx.mock.calls.find(([s]) => s.startsWith("UPDATE"));
    expect(updated?.[1]).toEqual([7, '{"canAddPatient":false,"canViewXrays":false,"unknown":{"keep":true}}', 31, doctor.permissions]);
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      entityId: 7, details: { previous: true, next: false, permission: "canAddPatient", reason: "تجربة محلية" },
    }));
    expect(m.tx.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  });

  it("refuses a stale draft, the wrong role, forbidden fields and changed owner authority without a write", async () => {
    expect((await edit(patch({ revision: "a".repeat(64) }), ctx())).status).toBe(409);
    row = { ...doctor, role: "assistant" };
    expect((await edit(patch(), ctx())).status).toBe(409);
    expect((await edit(patch({ canViewXrays: true }), ctx())).status).toBe(400);
    row = doctor;
    m.owner.mockResolvedValueOnce(owner).mockResolvedValueOnce({ ...owner, authorizationFingerprint: "changed" });
    expect((await edit(patch(), ctx())).status).toBe(403);
    expect(m.tx.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
    expect(m.audit).not.toHaveBeenCalled();
  });
});
