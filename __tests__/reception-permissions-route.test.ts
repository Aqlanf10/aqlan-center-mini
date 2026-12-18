import { beforeEach, describe, expect, it, vi } from "vitest";
import { receptionPermissionsView } from "../lib/reception-permissions-revision";

const f = vi.hoisted(() => ({
  session: vi.fn(),
  owner: vi.fn(),
  audit: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: f.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: f.owner }));
vi.mock("@/lib/db", () => ({
  ensureSchema: vi.fn(),
  getPool: () => ({ query: f.query, connect: async () => ({ query: f.query, release: f.release }) }),
  insertAuditRow: f.audit,
  usesSharedLocalDatabaseConnection: () => false,
}));
import { GET, PATCH } from "../app/api/staff-access/[id]/route";

const target = { id: 2, role: "reception", is_active: true, permissions: '{"canCollectPayments":true,"canUseAiChat":false}' };
const context = { params: Promise.resolve({ id: "2" }) };
const owner = { isVerifiedOwner: true, boundOwnerUserId: 1, authorizationFingerprint: "verified-for-test" };
const request = (
  revision = receptionPermissionsView(target)!.revision,
  grants: Record<string, boolean> = { canCollectPayments: false },
) =>
  new Request("http://localhost/api/staff-access/2", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision, grants, reason: "تسوية نموذج اختبار" }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  f.session.mockResolvedValue({ userId: 1, username: "synthetic-owner", role: "admin" });
  f.owner.mockResolvedValue(owner);
  f.query.mockImplementation(async (sql: string) => ({
    rows: sql.includes("ANY($1::int[])")
      ? [
          { id: 1, role: "admin", is_active: true, permissions: null },
          target,
        ]
      : sql.startsWith("SELECT id, role")
        ? [target]
        : sql.startsWith("UPDATE") || sql.startsWith("INSERT INTO staff_revocation_evidence")
          ? [{ id: 2 }]
          : [],
  }));
  f.audit.mockResolvedValue(undefined);
});

describe("bounded staff permissions endpoint", () => {
  it("returns only supported grants and no cache for an authorized view", async () => {
    const reply = await GET(new Request("http://localhost"), context);
    expect(reply.headers.get("cache-control")).toBe("private, no-store");
    expect(await reply.json()).toEqual({ staff: { id: 2, ...receptionPermissionsView(target) } });
  });

  it("reads saved reception reasons without inventing reasons for older events", async () => {
    f.query.mockImplementation(async (sql: string) => ({ rows: sql.includes("FROM audit_log") ? [
      { id: "12", actor: "synthetic-owner", created_at: "2026-01-02T10:00:00Z", changes: { canPrintOwnReceipts: true }, reason: "سبب محفوظ" },
      { id: "11", actor: "synthetic-owner", created_at: "2026-01-01T10:00:00Z", changes: { canCollectPayments: false } },
    ] : [target] }));
    const response = await GET(new Request("http://localhost/api/staff-access/2?view=audit"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ staffId: 2, audit: [
      { id: "12", actor: "synthetic-owner", createdAt: "2026-01-02T10:00:00Z", changes: { canPrintOwnReceipts: true }, reason: "سبب محفوظ" },
      { id: "11", actor: "synthetic-owner", createdAt: "2026-01-01T10:00:00Z", changes: { canCollectPayments: false }, reason: null },
    ] });
    expect(f.audit).not.toHaveBeenCalled();
  });

  it("denies an ordinary role without exposing the target or writing a row", async () => {
    f.owner.mockResolvedValue({ ...owner, isVerifiedOwner: false });
    expect((await PATCH(request(), context)).status).toBe(403);
    expect(f.query).not.toHaveBeenCalled();
  });

  it("checks a locked revision and records the specific change before commit", async () => {
    const reply = await PATCH(request(), context);
    expect(reply.status).toBe(200);
    expect((await reply.json()).staff.grants.canCollectPayments).toBe(false);
    const statements = f.query.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe("BEGIN");
    expect(statements).toContainEqual(expect.stringContaining("FOR UPDATE"));
    expect(statements).toContainEqual(expect.stringContaining("UPDATE users"));
    expect(statements).toContainEqual(expect.stringContaining("LOCK TABLE audit_log"));
    expect(statements.at(-1)).toBe("COMMIT");
    const updateIdx = statements.findIndex((s) => s.includes("UPDATE users"));
    const commitIdx = statements.lastIndexOf("COMMIT");
    expect(f.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entityId: 2, details: expect.objectContaining({ changes: { canCollectPayments: false } }) }));
    expect(f.query.mock.invocationCallOrder[updateIdx]!).toBeLessThan(f.audit.mock.invocationCallOrder[0]!);
    expect(f.audit.mock.invocationCallOrder[0]!).toBeLessThan(f.query.mock.invocationCallOrder[commitIdx]!);
  });

  it("refuses stale state and missing prerequisites without writing, rolls back grants when audit fails, and allows durable pure revocation", async () => {
    expect((await PATCH(request("0".repeat(64)), context)).status).toBe(409);
    const prereqRes = await PATCH(request(undefined, { canViewInvoices: false }), context);
    expect(prereqRes.status).toBe(400);
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
    expect(f.audit).not.toHaveBeenCalled();

    // Grant under audit outage must roll back with 503
    f.audit.mockRejectedValue(Object.assign(new Error("audit sink offline"), { code: "PDA01" }));
    const grantFail = await PATCH(request(undefined, { canPrintOwnReceipts: true }), context);
    expect(grantFail.status).toBe(503);
    expect(f.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");

    // Pure revocation under audit outage falls back to durable evidence when ready
    f.query.mockImplementation(async (sql: string) => ({
      rows: sql.startsWith("SELECT id, role")
        ? [
            { id: 1, role: "admin", is_active: true, permissions: null },
            target,
          ]
        : sql.includes("staff_revocation_append_only")
          ? [{ ready: true }]
          : sql.startsWith("UPDATE") || sql.startsWith("INSERT INTO staff_revocation_evidence")
            ? [{ id: 2 }]
            : [],
    }));
    const revokeRes = await PATCH(request(undefined, { canCollectPayments: false }), context);
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.headers.get("X-Staff-Permission-Audit")).toBe("pending");
    expect((await revokeRes.json()).auditPending).toBe(true);
  });
});
