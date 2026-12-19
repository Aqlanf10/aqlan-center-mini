import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";
import { HR_CONTRACTS_ATTENDANCE_LEAVES_SQL } from "../lib/hr-contracts-attendance-schema";
import { HR_PAYROLL_SQL } from "../lib/hr-payroll-schema";
import { sqlExcludeTrashedHrContract } from "../lib/owner-hr-trash-sql";
import {
  isLiveSoftTrashEnabledInMini,
  OWNER_RECORD_POLICY_CATALOG,
  OWNER_TRASH_MODULES,
} from "../lib/owner-trash-policy";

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
    await client.query("INSERT INTO qa_audit(action, entity_id) VALUES($1, $2)", [input.action, input.entityId]);
  },
}));

import { GET, POST } from "../app/api/owner/trash/route";

let db: PGlite;
let draftContractId = 0;
let patientId = 0;

const ownerSession: SessionPayload = {
  userId: 11,
  username: "syn-owner",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-cred-v1",
};
const adminOnlySession: SessionPayload = {
  userId: 12,
  username: "syn-admin",
  role: "admin",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-cred-v2",
};
const doctorSession: SessionPayload = {
  userId: 13,
  username: "syn-doctor",
  role: "doctor",
  expiresAt: Date.now() + 3_600_000,
  credentialVersion: "syn-cred-v3",
};
const verifiedOwner = {
  isVerifiedOwner: true,
  boundOwnerUserId: 11,
  authorizationFingerprint: "syn-fp-owner-11",
};

const postJson = (data: object) =>
  POST(
    new Request("http://synthetic.invalid/api/owner/trash", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }),
  );

const activeContracts = (id: number) =>
  db.query(`SELECT c.id, c.status FROM hr_contracts c WHERE c.id = $1 AND ${sqlExcludeTrashedHrContract("c.id")}`, [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE hr_staff(id serial PRIMARY KEY, full_name text NOT NULL DEFAULT 'SYN موظف اختبار', user_id integer);
    CREATE TABLE parties(id serial PRIMARY KEY);
    CREATE TABLE patients(id serial PRIMARY KEY, patient_number text, full_name text NOT NULL);
    CREATE TABLE qa_audit(action text NOT NULL, entity_id int NOT NULL);
  `);
  const settingsSql = HR_PAYROLL_SQL.match(/CREATE TABLE IF NOT EXISTS hr_settings \([\s\S]+?\);/)?.[0];
  const contractsSql = HR_CONTRACTS_ATTENDANCE_LEAVES_SQL.match(/CREATE TABLE IF NOT EXISTS hr_contracts \([\s\S]+?\);/)?.[0];
  if (!settingsSql || !contractsSql) throw new Error("Missing HR DDL fixtures");
  await db.exec(settingsSql);
  await db.exec(contractsSql);

  await db.exec("INSERT INTO hr_staff(full_name) VALUES ('SYN د. اختبار السلة')");
  draftContractId = (
    await db.query<{ id: number }>(
      `INSERT INTO hr_contracts(staff_id, contract_number, template_kind, title, start_date, compensation_kind, created_by)
       VALUES (1, 'SYN-CON-1', 'support_staff', 'SYN مسودة عقد اختبار', '2026-12-01', 'salary', 'syn')
       RETURNING id`,
    )
  ).rows[0].id;
  patientId = (
    await db.query<{ id: number }>(
      `INSERT INTO patients(patient_number, full_name) VALUES ('SYN-P-100', 'SYN مريض اختبار') RETURNING id`,
    )
  ).rows[0].id;

  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
}, 45000);

afterAll(async () => {
  await db?.close();
});

describe("Owner Trash unified policy & API parity (synthetic)", () => {
  it("exposes all 7 modules and 39 entity policies with honest Mini live mutation scope", () => {
    expect(OWNER_TRASH_MODULES).toHaveLength(7);
    expect(Object.keys(OWNER_RECORD_POLICY_CATALOG)).toHaveLength(39);
    expect(isLiveSoftTrashEnabledInMini("hr_contract")).toBe(true);
    expect(isLiveSoftTrashEnabledInMini("hr_staff")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("patient")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("payment")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("audit_log")).toBe(false);
  });

  it("refuses unauthenticated (401), non-owner admin (403), and doctor/staff (403) before reading body", async () => {
    mock.session.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);

    mock.session.mockResolvedValueOnce(doctorSession);
    expect((await GET()).status).toBe(403);

    mock.session.mockResolvedValueOnce(adminOnlySession);
    mock.owner.mockResolvedValueOnce({ isVerifiedOwner: false, boundOwnerUserId: 11, authorizationFingerprint: null });
    const req = new Request("http://synthetic.invalid/api/owner/trash", {
      method: "POST",
      body: "must-not-parse",
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(req.bodyUsed).toBe(false);
  });

  it("returns full policy catalog and draft candidates on GET for verified owner", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.retentionDays).toBe(30);
    expect(data.autoPurge).toBe(false);
    expect(data.liveMutationKinds).toEqual(["hr_contract"]);
    expect(data.draftContracts).toEqual([
      expect.objectContaining({ id: draftContractId, contractNumber: "SYN-CON-1" }),
    ]);
  });

  it("returns read-only policy preview for non-contract kinds and blocks direct soft-trash (409)", async () => {
    const staffPrev = await postJson({ operation: "preview", entityKind: "hr_staff", entityId: 1 });
    expect(staffPrev.status).toBe(200);
    expect(await staffPrev.json()).toMatchObject({
      entityKind: "hr_staff",
      eligible: false,
      readOnly: true,
      liveMutationEnabled: false,
      autoPurge: false,
    });

    const patientPrev = await postJson({ operation: "preview", entityKind: "patient", entityId: patientId });
    expect(patientPrev.status).toBe(200);
    expect(await patientPrev.json()).toMatchObject({
      entityKind: "patient",
      eligible: false,
      readOnly: true,
      recommendedAlternative: "archive_deactivate",
    });

    const paymentPrev = await postJson({ operation: "preview", entityKind: "payment", entityId: 99 });
    expect(paymentPrev.status).toBe(200);
    expect(await paymentPrev.json()).toMatchObject({
      entityKind: "payment",
      eligible: false,
      recommendedAlternative: "reverse_counter_entry",
    });

    const auditPrev = await postJson({ operation: "preview", entityKind: "audit_log", entityId: 1 });
    expect(auditPrev.status).toBe(200);
    expect(await auditPrev.json()).toMatchObject({
      entityKind: "audit_log",
      eligible: false,
      recommendedAlternative: "protected_immutable",
    });

    const refused = await postJson({
      operation: "trash",
      entityKind: "patient",
      entityId: patientId,
      version: "v1",
      reason: "SYN محاولة نقل مريض",
    });
    expect(refused.status).toBe(409);
  });

  it("soft-trashes and restores draft contract without hard-delete, writing audit rows and refusing expired override", async () => {
    const prevRes = await postJson({ operation: "preview", entityKind: "hr_contract", entityId: draftContractId });
    const prev = await prevRes.json();
    expect(prev).toMatchObject({
      entityKind: "hr_contract",
      entityId: draftContractId,
      eligible: true,
      liveMutationEnabled: true,
      retentionDays: 30,
      autoPurge: false,
    });

    const moveRes = await postJson({
      operation: "trash",
      entityKind: "hr_contract",
      entityId: draftContractId,
      version: prev.version,
      reason: "SYN مسودة تجريبية مكررة",
    });
    expect(moveRes.status).toBe(200);
    const moved = await moveRes.json();

    expect((await activeContracts(draftContractId)).rows).toEqual([]);
    expect((await db.query("SELECT id, status FROM hr_contracts WHERE id = $1", [draftContractId])).rows).toEqual([
      { id: draftContractId, status: "draft" },
    ]);

    const overrideRefused = await postJson({
      operation: "restore",
      trashId: moved.trashId,
      reason: "SYN محاولة تجاوز المهلة",
      allowExpiredOverride: true,
    });
    expect(overrideRefused.status).toBe(409);

    const restoreRes = await postJson({
      operation: "restore",
      trashId: moved.trashId,
      reason: "SYN استعادة المسودة",
    });
    expect(restoreRes.status).toBe(200);
    expect((await activeContracts(draftContractId)).rows).toEqual([{ id: draftContractId, status: "draft" }]);

    expect((await db.query("SELECT action FROM qa_audit ORDER BY action")).rows).toEqual([
      { action: "hr.contract.restore" },
      { action: "hr.contract.trash" },
    ]);
  });

  it("rolls back if owner proof changes mid-transaction", async () => {
    const prev = await (await postJson({ operation: "preview", entityKind: "hr_contract", entityId: draftContractId })).json();
    const auditBefore = await db.query("SELECT count(*)::int AS n FROM qa_audit");
    mock.owner
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce({ ...verifiedOwner, authorizationFingerprint: "syn-fp-rotated" });

    const res = await postJson({
      operation: "trash",
      entityKind: "hr_contract",
      entityId: draftContractId,
      version: prev.version,
      reason: "SYN دوران إثبات الملكية",
    });
    expect(res.status).toBe(403);
    expect((await activeContracts(draftContractId)).rows).toHaveLength(1);
    expect((await db.query("SELECT count(*)::int AS n FROM qa_audit")).rows).toEqual(auditBefore.rows);
  });
});
