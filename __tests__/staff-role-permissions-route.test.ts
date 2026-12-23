import { beforeEach, describe, expect, it, vi } from "vitest";
import { staffRolePermissionsView } from "../lib/staff-role-permissions-revision";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  owner: vi.fn(),
  audit: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: m.owner }));
vi.mock("@/lib/db", () => ({
  ensureSchema: vi.fn(),
  getPool: () => ({ query: m.query, connect: async () => ({ query: m.query, release: m.release }) }),
  insertAuditRow: m.audit,
  usesSharedLocalDatabaseConnection: () => false,
}));

import { GET, PATCH } from "../app/api/staff-access/[id]/role-grants/route";

const targetAdmin = { id: 5, role: "admin", is_active: true, permissions: null };
const ctx = { params: Promise.resolve({ id: "5" }) };
const verifiedOwner = { isVerifiedOwner: true, boundOwnerUserId: 1, authorizationFingerprint: "verified-owner-fp" };

function patchReq(grants: Record<string, boolean>, revision = staffRolePermissionsView(targetAdmin)!.revision) {
  return new Request("http://localhost/api/staff-access/5/role-grants", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision, grants, reason: "سبب اختبار اصطناعي" }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue({ userId: 1, username: "owner.syn", role: "admin" });
  m.owner.mockResolvedValue(verifiedOwner);
  m.audit.mockResolvedValue(undefined);
  m.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes("ANY($1::int[])")
      ? [{ id: 1, role: "admin", is_active: true, permissions: null }, targetAdmin]
      : sql.startsWith("SELECT id, role")
        ? [targetAdmin]
        : sql.includes("staff_revocation_append_only")
          ? [{ ready: true }]
          : sql.startsWith("UPDATE") || sql.startsWith("INSERT INTO staff_revocation_evidence")
            ? [{ id: 5 }]
            : [],
  }));
});

describe("/api/staff-access/[id]/role-grants", () => {
  it("denies non-owner admin and self-edit with 403", async () => {
    m.owner.mockResolvedValue({ ...verifiedOwner, isVerifiedOwner: false });
    expect((await GET(new Request("http://localhost"), ctx)).status).toBe(403);
    expect((await PATCH(patchReq({ canViewAudit: false }), ctx)).status).toBe(403);

    m.owner.mockResolvedValue(verifiedOwner);
    expect((await PATCH(patchReq({ canViewAudit: false }), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
  });

  it("saves audited non-owner admin revocation and blocks missing prerequisite with 400", async () => {
    const okRes = await PATCH(patchReq({ canViewAudit: false }), ctx);
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).staff.grants.canViewAudit).toBe(false);
    expect(m.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "user.role-permissions.update",
        entityId: 5,
        details: expect.objectContaining({ targetRole: "admin", changes: { canViewAudit: false } }),
      }),
    );

    const prereqRes = await PATCH(patchReq({ canViewInventory: false }), ctx);
    expect(prereqRes.status).toBe(400);
  });

  it("rolls back grant during audit outage (503) and allows durable pure revocation (200 auditPending)", async () => {
    m.audit.mockRejectedValue(Object.assign(new Error("audit offline"), { code: "PDA01" }));

    const doc = { id: 6, role: "doctor", is_active: true, permissions: null };
    m.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("ANY($1::int[])")
        ? [{ id: 1, role: "admin", is_active: true, permissions: null }, doc]
        : sql.includes("staff_revocation_append_only")
          ? [{ ready: true }]
          : sql.startsWith("UPDATE") || sql.startsWith("INSERT INTO staff_revocation_evidence")
            ? [{ id: 6 }]
            : [],
    }));
    const docRev = staffRolePermissionsView(doc)!.revision;
    const grantFail = await PATCH(
      new Request("http://localhost/api/staff-access/6/role-grants", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: docRev, grants: { canViewAllPatients: true }, reason: "منح وقت تعطل" }),
      }),
      { params: Promise.resolve({ id: "6" }) },
    );
    expect(grantFail.status).toBe(503);
    expect(m.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");

    m.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes("ANY($1::int[])")
        ? [{ id: 1, role: "admin", is_active: true, permissions: null }, targetAdmin]
        : sql.includes("staff_revocation_append_only")
          ? [{ ready: true }]
          : sql.startsWith("UPDATE") || sql.startsWith("INSERT INTO staff_revocation_evidence")
            ? [{ id: 5 }]
            : [],
    }));
    const revokeRes = await PATCH(patchReq({ canViewAudit: false }), ctx);
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.headers.get("X-Staff-Permission-Audit")).toBe("pending");
    expect((await revokeRes.json()).auditPending).toBe(true);
  });
});
