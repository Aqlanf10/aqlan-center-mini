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
const request = (revision = receptionPermissionsView(target)!.revision) =>
  new Request("http://localhost/api/staff-access/2", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision, grants: { canCollectPayments: false }, reason: "تسوية نموذج اختبار" }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  f.session.mockResolvedValue({ userId: 1, username: "synthetic-owner", role: "admin" });
  f.owner.mockResolvedValue(owner);
  f.query.mockImplementation(async (sql: string) => ({ rows: sql.startsWith("SELECT") ? [target] : sql.startsWith("UPDATE") ? [{ id: 2 }] : [] }));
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
    expect(statements).toEqual(["BEGIN", expect.stringContaining("FOR UPDATE"), expect.stringContaining("UPDATE users"), "COMMIT"]);
    expect(f.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entityId: 2, details: expect.objectContaining({ changes: { canCollectPayments: false } }) }));
    expect(f.audit.mock.invocationCallOrder[0]).toBeLessThan(f.query.mock.invocationCallOrder[3]!);
  });

  it("refuses stale state without changing existing grants and rolls back if audit fails", async () => {
    expect((await PATCH(request("0".repeat(64)), context)).status).toBe(409);
    expect(f.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
    expect(f.audit).not.toHaveBeenCalled();
    f.audit.mockRejectedValue(new Error("test audit unavailable"));
    expect((await PATCH(request(), context)).status).toBe(503);
    expect(f.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
  });
});
