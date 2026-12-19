import { beforeEach, describe, expect, it, vi } from "vitest";
import { financeEditorView, type FinanceEditorRow } from "../lib/finance-permissions-revision";

const db = vi.hoisted(() => ({
  session: vi.fn(), owner: vi.fn(), query: vi.fn(), connect: vi.fn(), txQuery: vi.fn(),
  audit: vi.fn(), release: vi.fn(), local: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: db.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: db.owner }));
vi.mock("@/lib/db", () => ({
  getPool: () => ({ connect: db.connect, query: db.query }), insertAuditRow: db.audit,
  usesSharedLocalDatabaseConnection: db.local,
}));
import { GET, PATCH } from "../app/api/staff-access/[id]/finance/route";

const actor = { id: 8, role: "admin", is_active: true, permissions: null };
const authorization = { isVerifiedOwner: true, boundOwnerUserId: 8, authorizationFingerprint: "verified-binding" };
const cashier: FinanceEditorRow = { id: 7, role: "cashier", is_active: true, permissions: '{"opaque":"keep","financeAccess":{"createExpenses":false,"futureOption":{"v":2}}}' };
const accountant: FinanceEditorRow = { ...cashier, role: "accountant", permissions: null };
const url = "http://local.test/api/staff-access/7/finance";
const ctx = (id = "7") => ({ params: Promise.resolve({ id }) });
const client = { query: db.txQuery, release: db.release };
const request = (grants: unknown, target = cashier, extras = {}) => new Request(url, {
  method: "PATCH", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ grants, revision: financeEditorView(target)!.revision, reason: "  ضبط تجريبي  ", ...extras }),
});
let target: FinanceEditorRow | null;
let presentActor: boolean;
let noUpdate: boolean;
const sql = () => db.txQuery.mock.calls.map(([q]) => q as string);
beforeEach(() => {
  vi.resetAllMocks();
  target = cashier; presentActor = true; noUpdate = false;
  db.session.mockResolvedValue({ userId: 8, username: "synthetic-owner", role: "admin" });
  db.owner.mockResolvedValue(authorization);
  db.query.mockImplementation(async () => ({ rows: target ? [target] : [] }));
  db.connect.mockResolvedValue(client);
  db.txQuery.mockImplementation(async (q: string) => ({
    rows: q.startsWith("SELECT") ? [...(presentActor ? [actor] : []), ...(target ? [target] : [])] :
      q.startsWith("UPDATE") && !noUpdate ? [{ id: 7 }] : [],
  }));
});

describe("verified-owner finance editor", () => {
  it.each([cashier, accountant])("only returns the role projection for $role", async subject => {
    target = subject;
    const res = await GET(new Request(url), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ staff: { id: 7, ...financeEditorView(subject) } });
    expect(db.connect).not.toHaveBeenCalled();
  });

  it.each(["absent-session", "unverified", "other-binding", "no-fingerprint", "self"])("does not expose a target or write for %s", async mode => {
    if (mode === "absent-session") db.session.mockResolvedValue(null);
    if (mode === "unverified") db.owner.mockResolvedValue({ ...authorization, isVerifiedOwner: false });
    if (mode === "other-binding") db.owner.mockResolvedValue({ ...authorization, boundOwnerUserId: 19 });
    if (mode === "no-fingerprint") db.owner.mockResolvedValue({ ...authorization, authorizationFingerprint: null });
    const params = ctx(mode === "self" ? "8" : "7");
    const get = await GET(new Request(url), params), patch = await PATCH(request({ operateShift: false }), params);
    for (const res of [get, patch]) {
      expect(res.status).toBe(mode === "absent-session" ? 401 : 403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(db.connect).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it.each([null, { ...cashier, role: "doctor" }, { ...cashier, is_active: false },
    { ...cashier, permissions: '{"schemaVersion":4}' }, { ...cashier, permissions: '{"financeAccess":{"collectPayments":"yes"}}' },
    { ...cashier, permissions: '{"financeAccess":null}' }])("leaves unavailable or unsupported stored policy unchanged", async row => {
    target = row;
    expect((await GET(new Request(url), ctx())).status).toBe(409);
    expect((await PATCH(request({ operateShift: false }), ctx())).status).toBe(409);
    expect(sql().some(s => s.startsWith("UPDATE"))).toBe(false);
    expect(db.audit).not.toHaveBeenCalled();
  });

  it("locks both accounts in a stable order, rechecks owner, changes selected grants and atomically audits", async () => {
    const res = await PATCH(request({ operateShift: false, createExpenses: false }), ctx());
    expect(res.status).toBe(200);
    const write = db.txQuery.mock.calls.find(([q]) => q.startsWith("UPDATE"));
    expect(write?.[0]).toMatch(/role=\$3 AND is_active\s+AND permissions IS NOT DISTINCT FROM \$4/);
    expect(write?.[1]).toEqual([7, expect.any(String), "cashier", cashier.permissions]);
    const saved = write![1][1];
    expect(JSON.parse(saved)).toEqual({ opaque: "keep", financeAccess: { futureOption: { v: 2 }, createExpenses: false, operateShift: false } });
    expect(await res.json()).toEqual({ staff: { id: 7, ...financeEditorView({ ...cashier, permissions: saved }) } });
    expect(db.txQuery.mock.calls[1]).toEqual([expect.stringMatching(/ORDER BY id FOR UPDATE/), [[8, 7]]]);
    expect(db.owner.mock.calls[1][1]).toBe(client);
    expect(db.owner.mock.invocationCallOrder[1]).toBeGreaterThan(db.txQuery.mock.invocationCallOrder[1]);
    expect(db.owner.mock.invocationCallOrder[1]).toBeLessThan(db.txQuery.mock.invocationCallOrder[2]);
    expect(db.audit).toHaveBeenCalledWith(client, { action: "user.finance-permissions.update", entity: "user", entityId: 7,
      actor: "synthetic-owner", actorRole: "admin", details: { targetRole: "cashier", changes: { operateShift: false }, reason: "ضبط تجريبي" } });
    const commitIdx = sql().lastIndexOf("COMMIT");
    expect(commitIdx).toBeGreaterThan(2);
    expect(db.audit.mock.invocationCallOrder[0]).toBeLessThan(db.txQuery.mock.invocationCallOrder[commitIdx]!);
    expect(sql().at(-1)).toBe("COMMIT");
  });

  it("edits accountant read scope without granting cashier operations", async () => {
    target = accountant;
    const ok = await PATCH(request({ viewReports: false }, accountant), ctx());
    expect(ok.status).toBe(200);
    const grants = (await ok.json()).staff.grants;
    expect(grants.viewReports).toBe(false);
    expect(grants).not.toHaveProperty("collectPayments");
    expect(Object.keys(grants)).toHaveLength(5);
  });

  it.each(["retired-binding", "changed-fingerprint", "actor-missing"])("revalidates actor and binding after lock: %s", async mode => {
    if (mode === "actor-missing") presentActor = false;
    else db.owner.mockResolvedValueOnce(authorization).mockResolvedValueOnce(mode === "retired-binding"
      ? { ...authorization, isVerifiedOwner: false } : { ...authorization, authorizationFingerprint: "new-binding" });
    expect((await PATCH(request({ collectPayments: false }), ctx())).status).toBe(403);
    expect(db.audit).not.toHaveBeenCalled();
    expect(sql().some(s => s.startsWith("UPDATE"))).toBe(false);
  });

  it.each(["stale", "no-op", "over-ceiling", "empty", "bad-grants", "bad-reason", "extra"])("does not write for %s", async mode => {
    const grants = mode === "no-op" ? { operateShift: true } : mode === "empty" ? {} : mode === "bad-grants" ? { collectPayments: "yes" } :
      mode === "over-ceiling" ? { operateShift: false, viewReports: true } : { operateShift: false };
    const extra = mode === "stale" ? { revision: "0".repeat(64) } : mode === "bad-reason" ? { reason: " " } : mode === "extra" ? { role: "admin" } : {};
    const res = await PATCH(request(grants, cashier, extra), ctx());
    expect(res.status).toBe(mode === "stale" ? 409 : mode === "no-op" ? 200 : 400);
    expect(db.audit).not.toHaveBeenCalled();
    expect(sql().some(s => s.startsWith("UPDATE"))).toBe(false);
    if (mode === "no-op") expect(await res.json()).toEqual({staff:{id:7,...financeEditorView(cashier)}});
  });

  it.each(["audit", "zero-row"])("rolls back, releases and makes no success claim on %s failure", async mode => {
    if (mode === "audit") db.audit.mockRejectedValue(new Error("audit unavailable"));
    if (mode === "zero-row") noUpdate = true;
    const res = await PATCH(request({ createExpenses: true }), ctx());
    expect(res.status).toBe(503);
    expect(sql().at(-1)).toBe("ROLLBACK");
    expect(sql()).not.toContain("COMMIT");
    expect(db.release).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized requests and refuses a shared local write connection", async () => {
    const oversized = new Request(url, { method: "PATCH", headers: { "Content-Length": "99999999" }, body: "{}" });
    expect((await PATCH(oversized, ctx())).status).toBe(413);
    db.local.mockReturnValue(true);
    expect((await PATCH(request({ collectPayments: false }), ctx())).status).toBe(503);
    expect(db.connect).not.toHaveBeenCalled();
  });
});

it("persists grant changes once on disposable SQL and rolls back the exact row if the audit insert fails", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE TABLE users (id integer PRIMARY KEY, role text NOT NULL, is_active boolean NOT NULL, permissions text);
      CREATE TABLE audit_log (entity_id integer NOT NULL, details jsonb NOT NULL);
      INSERT INTO users VALUES (8,'admin',true,NULL),(7,'cashier',true,NULL),(9,'accountant',true,NULL);
    `);
    const execute = (statement: string, params?: unknown[]) => pg.query(statement, params);
    db.query.mockImplementation(execute);
    db.txQuery.mockImplementation(execute);
    db.audit.mockImplementation(async (tx, entry) => {
      await tx.query("INSERT INTO audit_log (entity_id, details) VALUES ($1,$2::jsonb)",
        [entry.entityId, JSON.stringify(entry.details)]);
    });
    const load = async () => (await (await GET(new Request(url), ctx())).json()).staff;
    const before = await load();
    expect(before.grants.collectPayments).toBe(true);
    const save = (revision: string, grants: unknown) => PATCH(request(grants, cashier, { revision }), ctx());
    expect((await save(before.revision, { collectPayments: false })).status).toBe(200);
    const after = await load();
    expect(after.grants).toEqual({ ...before.grants, collectPayments: false });
    expect((await save(before.revision, { collectPayments: true })).status).toBe(409);
    expect((await save(after.revision, { collectPayments: false })).status).toBe(200);
    expect(await load()).toEqual(after);
    const allUsers = async () => (await pg.query("SELECT id,role,is_active,permissions FROM users ORDER BY id")).rows;
    const savedUsers = await allUsers();
    expect(savedUsers).toEqual([
      { id: 7, role: "cashier", is_active: true, permissions: '{"financeAccess":{"collectPayments":false}}' },
      { id: 8, role: "admin", is_active: true, permissions: null },
      { id: 9, role: "accountant", is_active: true, permissions: null },
    ]);
    expect((await pg.query("SELECT entity_id,details FROM audit_log")).rows).toEqual([{
      entity_id: 7, details: { changes: { collectPayments: false }, reason: "ضبط تجريبي", targetRole: "cashier" },
    }]);
    db.audit.mockRejectedValue(new Error("audit insert unavailable"));
    expect((await save(after.revision, { collectPayments: true })).status).toBe(503);
    expect(await allUsers()).toEqual(savedUsers);
    expect((await pg.query("SELECT count(*)::int AS n FROM audit_log")).rows).toEqual([{ n: 1 }]);
  } finally {
    await pg.close();
  }
}, 15_000);
