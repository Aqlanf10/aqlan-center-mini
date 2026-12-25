import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  query: vi.fn(), audit: vi.fn(),
  proof: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: async () => ({ userId: 1, username: "test-verifier", role: "admin" }) }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: h.proof }));
vi.mock("@/lib/db", () => ({
  ensureSchema: vi.fn(),
  getPool: () => ({ query: h.query, connect: async () => ({ query: h.query, release: () => {} }) }),
  usesSharedLocalDatabaseConnection: () => false,
  insertAuditRow: h.audit,
}));
import { GET, PATCH } from "../app/api/staff-access/[id]/route";
import { readReceptionMoneyPermissions } from "../lib/reception-collection-scope";

let db: PGlite;
const context = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const endpoint = "http://localhost/api/staff-access";

beforeEach(async () => {
  db = new PGlite();
  h.proof.mockResolvedValue({ isVerifiedOwner: true, boundOwnerUserId: 1, authorizationFingerprint: "synthetic" });
  h.query.mockImplementation((sql: string, values?: unknown[]) => db.query(sql, values));
  h.audit.mockImplementation(async (_client, input) => {
    await db.query(
      "INSERT INTO audit_log (action, entity, entity_id, actor, details) VALUES ($1, $2, $3, $4, $5::jsonb)",
      [input.action, input.entity, String(input.entityId), input.actor, JSON.stringify(input.details)],
    );
  });
  await db.exec(`
    CREATE TABLE users(id int PRIMARY KEY, username text, role text, is_active boolean, permissions text);
    CREATE TABLE audit_log(id serial PRIMARY KEY, entity text, entity_id text, action text, actor text, created_at timestamptz DEFAULT now(), details jsonb);
    INSERT INTO users VALUES
      (1, 'test-verifier', 'admin', true, NULL),
      (2, 'synthetic-desk-one', 'reception', true, '{"canCollectPayments":true,"canPrintOwnReceipts":true,"canUseAiChat":false}'),
      (3, 'synthetic-desk-two', 'reception', true, '{"canCollectPayments":true,"canPrintOwnReceipts":true}');
  `);
});
afterEach(() => db.close());

describe("central reception grants on a disposable SQL database", () => {
  it("revokes a single grant on the next permission read, leaves the other employee and grants alone, and audits it", async () => {
    const before = await GET(new Request(`${endpoint}/2`), context(2));
    const { staff } = await before.json();
    const write = () => PATCH(new Request(`${endpoint}/2`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: staff.revision, grants: { canCollectPayments: false }, reason: "حالة اصطناعية" }),
    }), context(2));
    expect((await write()).status).toBe(200);
    const live = await readReceptionMoneyPermissions({ query: h.query }, "synthetic-desk-one");
    expect(live).toMatchObject({ canCollectPayments: false, canPrintOwnReceipts: true });
    expect(await readReceptionMoneyPermissions({ query: h.query }, "synthetic-desk-two")).toMatchObject({ canCollectPayments: true, canPrintOwnReceipts: true });
    expect((await write()).status).toBe(409);
    expect((await db.query("SELECT entity_id, details FROM audit_log")).rows).toEqual([
      { entity_id: "2", details: { reason: "حالة اصطناعية", changes: { canCollectPayments: false } } },
    ]);
    await db.query(
      "INSERT INTO audit_log (action, entity, entity_id, actor, details) VALUES ($1, $2, $3, $4, $5::jsonb)",
      ["user.finance-permissions.update", "user", "3", "synthetic-other-reviewer", JSON.stringify({ changes: { canPrintOwnReceipts: false } })],
    );
    const history = await GET(new Request(`${endpoint}/2?view=audit`), context(2));
    const { audit } = await history.json();
    expect(audit).toHaveLength(1);
    expect(Object.keys(audit[0]).sort()).toEqual(["actor", "changes", "createdAt", "id", "reason"]);
    expect(audit[0].reason).toBe("حالة اصطناعية");
    expect(audit[0].changes).toEqual({ canCollectPayments: false });
  });

  it("persists operational revocations and explicit administrative grants while keeping peer accounts isolated at defaults", async () => {
    const before = await GET(new Request(`${endpoint}/2`), context(2));
    const { staff } = await before.json();
    expect(staff.grants.canCreateAppointments).toBe(true);
    expect(staff.grants.canViewInventory).toBe(false);
    expect(staff.grants.canViewSettings).toBe(false);
    expect(staff.grants.canViewHrDirectory).toBe(false);

    const res = await PATCH(
      new Request(`${endpoint}/2`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          revision: staff.revision,
          grants: {
            canCreateAppointments: false,
            canViewInventory: true,
            canRecordInventoryMovements: true,
            canViewSettings: true,
          },
          reason: "تخصيص صلاحيات الحجز والمخزون والإعدادات",
        }),
      }),
      context(2),
    );
    expect(res.status).toBe(200);
    const afterOne = await (await GET(new Request(`${endpoint}/2`), context(2))).json();
    const peerTwo = await (await GET(new Request(`${endpoint}/3`), context(3))).json();
    expect(afterOne.staff.grants.canCreateAppointments).toBe(false);
    expect(afterOne.staff.grants.canViewInventory).toBe(true);
    expect(afterOne.staff.grants.canRecordInventoryMovements).toBe(true);
    expect(afterOne.staff.grants.canViewSettings).toBe(true);
    expect(peerTwo.staff.grants.canCreateAppointments).toBe(true);
    expect(peerTwo.staff.grants.canViewInventory).toBe(false);
    expect(peerTwo.staff.grants.canRecordInventoryMovements).toBe(false);
    expect(peerTwo.staff.grants.canViewSettings).toBe(false);
  });
});
