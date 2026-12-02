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
    await db.query("INSERT INTO audit_staff_test (subject, detail) VALUES ($1, $2::jsonb)", [input.entityId, JSON.stringify(input.details)]);
  });
  await db.exec(`
    CREATE TABLE users(id int PRIMARY KEY, username text, role text, is_active boolean, permissions text);
    CREATE TABLE audit_staff_test(subject int, detail jsonb);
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
    expect((await db.query("SELECT subject, detail FROM audit_staff_test")).rows).toEqual([
      { subject: 2, detail: { reason: "حالة اصطناعية", changes: { canCollectPayments: false } } },
    ]);
  });
});
