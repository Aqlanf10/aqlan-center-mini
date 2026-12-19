import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";
import { HR_CONTRACTS_ATTENDANCE_LEAVES_SQL } from "../lib/hr-contracts-attendance-schema";
import { HR_PAYROLL_SQL } from "../lib/hr-payroll-schema";
import { sqlExcludeTrashedHrContract } from "../lib/owner-hr-trash-sql";

const mock = vi.hoisted(() => ({ owner: vi.fn(), session: vi.fn(), revalidate: vi.fn() }));
vi.mock("../lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: mock.owner }));
vi.mock("../lib/session", () => ({ requireSession: mock.session, revalidateSessionInTransaction: mock.revalidate }));
vi.mock("../lib/db", () => ({
  getPool: () => ({
    connect: async () => ({
      query: (sql: string, values?: unknown[]) => db.query(sql, values),
      release: () => {},
    }),
  }),
  insertAuditRow: async (client: DbClient, input: { action: string; entityId: number }) => {
    await client.query("INSERT INTO qa_audit VALUES($1,$2)", [input.action, input.entityId]);
  },
}));

import { GET, POST } from "../app/api/owner/hr-trash/route";

let db: PGlite;
let contract = 0;
const auth: SessionPayload = {
  userId: 7, username: "qa-owner", role: "admin", expiresAt: Date.now() + 3_600_000,
  credentialVersion: "synthetic",
};
const verified = { isVerifiedOwner: true, boundOwnerUserId: 7, authorizationFingerprint: "synthetic-proof" };
const post = (data: object) => POST(new Request("http://synthetic.invalid/api/owner/hr-trash", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
}));
const run = (operation: string, rest: object = {}) => post({ operation, entityKind: "hr_contract", entityId: contract, ...rest });
const rows = (id: number) => db.query("SELECT c.id, c.status FROM hr_contracts c WHERE c.id=$1 AND " + sqlExcludeTrashedHrContract("c.id"), [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE hr_staff(id serial PRIMARY KEY, full_name text NOT NULL DEFAULT 'Synthetic staff', user_id integer);
    CREATE TABLE parties(id serial PRIMARY KEY);
    CREATE TABLE qa_audit(action text NOT NULL, entity_id int NOT NULL);
  `);
  // Use the real existing settings and contract DDL, excluding unrelated domain relations.
  const settings = HR_PAYROLL_SQL.match(/CREATE TABLE IF NOT EXISTS hr_settings \([\s\S]+?\);/)?.[0];
  const contracts = HR_CONTRACTS_ATTENDANCE_LEAVES_SQL.match(/CREATE TABLE IF NOT EXISTS hr_contracts \([\s\S]+?\);/)?.[0];
  if (!settings || !contracts) throw new Error("Missing Mini HR SQL fixture");
  await db.exec(settings);
  await db.exec(contracts);
  await db.exec("INSERT INTO hr_staff DEFAULT VALUES");
  const result = await db.query<{ id: number }>(`
     INSERT INTO hr_contracts(staff_id, contract_number, template_kind, title, start_date, compensation_kind, created_by)
     VALUES (1,'QA-1','support_staff','Synthetic draft','2026-12-01','salary','qa') RETURNING id`);
  contract = result.rows[0].id;
  mock.session.mockResolvedValue(auth);
  mock.revalidate.mockResolvedValue(auth);
  mock.owner.mockResolvedValue(verified);
});
afterAll(async () => db?.close());

it("requires protected ownership and revalidation before consuming a mutation body", async () => {
  mock.owner.mockResolvedValueOnce({ ...verified, isVerifiedOwner: false });
  const req = new Request("http://synthetic.invalid", { method: "POST", body: "not parsed" });
  const response = await POST(req);
  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(req.bodyUsed).toBe(false);
  mock.revalidate.mockResolvedValueOnce(null);
  expect((await GET()).status).toBe(403);
});

it("refuses stale drafts and transfers, hides, then restores the original row with both audit records", async () => {
  const draft = await (await run("preview")).json();
  expect(draft).toMatchObject({ id: contract, eligible: true, retentionDays: 30 });
  const stale = await run("trash", { version: "stale", reason: "Synthetic test reason" });
  expect(stale.status).toBe(409);
  expect((await rows(contract)).rows).toHaveLength(1);
  const response = await run("trash", { version: draft.version, reason: "Synthetic test reason" });
  expect(response.status).toBe(200);
  const moved = await response.json();
  expect((await rows(contract)).rows).toEqual([]);
  const kept = await db.query("SELECT id, status FROM hr_contracts WHERE id=$1", [contract]);
  expect(kept.rows).toEqual([{ id: contract, status: "draft" }]);
  expect(await (await GET()).json()).toMatchObject({ items: [{ trashId: moved.trashId, restoredAt: null }] });
  expect((await run("trash", { version: draft.version, reason: "Duplicate synthetic action" })).status).toBe(409);
  expect((await run("restore", { trashId: moved.trashId, reason: "Restore synthetic draft" })).status).toBe(200);
  expect((await rows(contract)).rows).toEqual([{ id: contract, status: "draft" }]);
  expect((await db.query("SELECT action FROM qa_audit ORDER BY action")).rows).toEqual([
    { action: "hr.contract.restore" }, { action: "hr.contract.trash" },
  ]);
});

it("blocks signed, approved or documented contracts and makes no changes", async () => {
  for (const [fragment] of [
    ["signed_by_staff=true"], ["signed_by_staff=false, approved_at=now()"],
    ["approved_at=null,attachment_refs='[\"synthetic\"]'::jsonb"],
  ]) {
    await db.query(`UPDATE hr_contracts SET ${fragment} WHERE id=$1`, [contract]);
    const result = await (await run("preview")).json();
    expect(result.eligible).toBe(false);
    expect((await run("trash", { version: result.version, reason: "Protected synthetic record" })).status).toBe(409);
    expect((await rows(contract)).rows).toHaveLength(1);
  }
});

it("rolls back an otherwise valid trash move if the owner proof changes before commit", async () => {
  await db.query("UPDATE hr_contracts SET attachment_refs='[]'::jsonb WHERE id=$1", [contract]);
  const draft = await (await run("preview")).json();
  expect(draft.eligible).toBe(true);
  const before = await db.query("SELECT count(*)::int AS n FROM qa_audit");
  mock.owner.mockResolvedValueOnce(verified).mockResolvedValueOnce(verified)
    .mockResolvedValueOnce({ ...verified, authorizationFingerprint: "new-owner-state" });
  expect((await run("trash", { version: draft.version, reason: "Synthetic proof rotation" })).status).toBe(403);
  expect((await rows(contract)).rows).toHaveLength(1);
  expect((await db.query("SELECT count(*)::int AS n FROM qa_audit")).rows).toEqual(before.rows);
});


it("previews linked staff, history and clean staff read-only without allowing a move", async () => {
  await db.exec("INSERT INTO hr_staff (full_name,user_id) VALUES ('Linked staff',7),('Clean staff',NULL)");
  const preview = async (entityId: number) => (await post({ operation: "preview", entityKind: "hr_staff", entityId })).json();
  expect(await preview(1)).toMatchObject({ eligible: false, readOnly: true, message: expect.stringContaining("مرتبط بسجلات") });
  expect(await preview(2)).toMatchObject({ eligible: false, message: expect.stringContaining("مرتبط بحساب") });
  expect(await preview(3)).toMatchObject({ eligible: false, message: expect.stringContaining("غير مفعّل") });
  const move = await post({ operation: "trash", entityKind: "hr_staff", entityId: 3, version: "any", reason: "synthetic" });
  expect(move.status).toBe(400);
  mock.owner.mockResolvedValueOnce({ ...verified, isVerifiedOwner: false });
  expect((await post({ operation: "preview", entityKind: "hr_staff", entityId: 3 })).status).toBe(403);
});
