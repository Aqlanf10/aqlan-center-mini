import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SessionPayload } from "../lib/auth";
import type { DbClient } from "../lib/db";
import { HR_CONTRACTS_ATTENDANCE_LEAVES_SQL } from "../lib/hr-contracts-attendance-schema";
import { OWNER_USER_TRASH_GUARD_SQL } from "../lib/owner-user-trash-schema";
import { HR_PAYROLL_SQL } from "../lib/hr-payroll-schema";
import {
  OWNER_HR_TRASH_SETTING_KEY,
  sqlExcludeTrashedAppointment,
  sqlExcludeTrashedEntity,
  sqlExcludeTrashedHrContract,
  sqlExcludeTrashedHrStaff,
  sqlExcludeTrashedLabOrder,
  sqlExcludeTrashedPatient,
  sqlExcludeTrashedVisit,
  sqlExcludeTrashedUser,
} from "../lib/owner-hr-trash-sql";
import {
  isLiveSoftTrashEnabledInMini,
  OWNER_RECORD_POLICY_CATALOG,
  OWNER_TRASH_ELIGIBLE_KINDS,
  OWNER_TRASH_LIVE_MUTATION_KINDS,
  OWNER_TRASH_MODULES,
  type OwnerRecordEntityKind,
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
  insertAuditRow: async (
    client: DbClient,
    input: { action: string; entity?: string | null; entityId: number; details?: Record<string, unknown> | null },
  ) => {
    await client.query(
      "INSERT INTO qa_audit(action, entity, entity_id, details) VALUES($1, $2, $3, $4::jsonb)",
      [input.action, input.entity ?? null, input.entityId, JSON.stringify(input.details ?? null)],
    );
  },
}));

import { GET, POST } from "../app/api/owner/trash/route";

let db: PGlite;
let draftContractId = 0;
let linkedStaffId = 0;
let cleanStaffId = 0;
let cleanPatientId = 0;
let blockedPatientId = 0;
let cleanAppointmentId = 0;
let blockedAppointmentId = 0;
let cleanVisitId = 0;
let signedVisitId = 0;
let cleanLabOrderId = 0;
let sentLabOrderId = 0;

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
const activeStaff = (id: number) =>
  db.query(`SELECT s.id FROM hr_staff s WHERE s.id = $1 AND ${sqlExcludeTrashedHrStaff("s.id")}`, [id]);
const activePatients = (id: number) =>
  db.query(`SELECT p.id, p.patient_number FROM patients p WHERE p.id = $1 AND ${sqlExcludeTrashedPatient("p.id")}`, [id]);
const activeAppointments = (id: number) =>
  db.query(`SELECT a.id FROM appointments a WHERE a.id = $1 AND ${sqlExcludeTrashedAppointment("a.id")}`, [id]);
const activeVisits = (id: number) =>
  db.query(`SELECT v.id FROM visits v WHERE v.id = $1 AND ${sqlExcludeTrashedVisit("v.id")}`, [id]);
const activeLabOrders = (id: number) =>
  db.query(`SELECT l.id FROM lab_orders l WHERE l.id = $1 AND ${sqlExcludeTrashedLabOrder("l.id")}`, [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE users(
      id integer PRIMARY KEY,
      username text NOT NULL UNIQUE,
      display_name text NOT NULL,
      role text NOT NULL DEFAULT 'staff',
      party_id integer,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE hr_staff(
      id serial PRIMARY KEY,
      full_name text NOT NULL DEFAULT 'SYN موظف اختبار',
      job_title text,
      work_status text NOT NULL DEFAULT 'active',
      user_id integer,
      updated_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE TABLE parties(id serial PRIMARY KEY, name text NOT NULL DEFAULT 'SYN جهة');
    CREATE TABLE patients(
      id serial PRIMARY KEY,
      patient_number text NOT NULL UNIQUE,
      full_name text NOT NULL,
      phone text
    );
    CREATE TABLE appointments(
      id serial PRIMARY KEY,
      patient_id integer NOT NULL REFERENCES patients(id),
      doctor_id integer,
      scheduled_date date NOT NULL,
      scheduled_time time NOT NULL,
      status text NOT NULL DEFAULT 'booked',
      arrived_at timestamptz
    );
    CREATE TABLE visits(
      id serial PRIMARY KEY,
      patient_id integer REFERENCES patients(id),
      appointment_id integer REFERENCES appointments(id),
      patient_name text NOT NULL,
      doctor_id integer,
      status text NOT NULL DEFAULT 'waiting',
      signed_at timestamptz,
      invoice_id integer
    );
    CREATE TABLE invoices(
      id serial PRIMARY KEY,
      invoice_number text NOT NULL UNIQUE,
      patient_id integer NOT NULL REFERENCES patients(id),
      status text NOT NULL DEFAULT 'open'
    );
    CREATE TABLE payables(
      id serial PRIMARY KEY,
      lab_order_id integer
    );
    CREATE TABLE lab_orders(
      id serial PRIMARY KEY,
      patient_id integer NOT NULL REFERENCES patients(id),
      doctor_id integer,
      lab_name text NOT NULL DEFAULT 'SYN مختبر',
      work_type text NOT NULL,
      status text NOT NULL DEFAULT 'needed',
      payable_id integer,
      cost_minor bigint,
      is_posted boolean NOT NULL DEFAULT true,
      visit_id integer
    );
    CREATE TABLE qa_audit(
      id serial PRIMARY KEY,
      action text NOT NULL,
      entity text,
      entity_id int NOT NULL,
      details jsonb
    );
  `);
  const settingsSql = HR_PAYROLL_SQL.match(/CREATE TABLE IF NOT EXISTS hr_settings \([\s\S]+?\);/)?.[0];
  const contractsSql = HR_CONTRACTS_ATTENDANCE_LEAVES_SQL.match(/CREATE TABLE IF NOT EXISTS hr_contracts \([\s\S]+?\);/)?.[0];
  if (!settingsSql || !contractsSql) throw new Error("Missing HR DDL fixtures");
  await db.exec(settingsSql);
  await db.exec(contractsSql);
  await db.exec(OWNER_USER_TRASH_GUARD_SQL);

  await db.exec(`
    INSERT INTO users(id, username, display_name, role, is_active) VALUES
      (11, 'syn-owner', 'SYN المالك', 'admin', true),
      (12, 'syn-admin', 'SYN المدير', 'admin', true),
      (14, 'syn-unused', 'SYN حساب غير مستخدم', 'assistant', false),
      (15, 'syn-active', 'SYN حساب نشط', 'assistant', true),
      (16, 'syn-history', 'SYN حساب مرتبط', 'assistant', false),
      (17, 'syn-legacy-prescriber', 'SYN طبيب سابق', 'doctor', false),
      (18, 'syn-previously-linked', 'SYN رابط سابق', 'assistant', false),
      (19, 'syn-fk-used', 'SYN حساب مستخدم', 'assistant', false);
    CREATE TABLE hr_staff_changes(field text, old_value text, new_value text);
    INSERT INTO hr_staff_changes(field,old_value,new_value) VALUES ('user_id','18',NULL);
    CREATE TABLE synthetic_user_attribution(user_id integer REFERENCES users(id));
    INSERT INTO synthetic_user_attribution(user_id) VALUES (19);
    CREATE TABLE audit_log(actor text NOT NULL);
    INSERT INTO audit_log(actor) VALUES ('syn-history');
    CREATE TABLE prescriptions(created_by text NOT NULL, doctor_party_id integer);
    INSERT INTO prescriptions(created_by,doctor_party_id) VALUES ('syn-legacy-prescriber',NULL);
  `);

  linkedStaffId = (
    await db.query<{ id: number }>(
      `INSERT INTO hr_staff(full_name, job_title, user_id) VALUES ('SYN موظف مرتبط', 'طبيب', 12) RETURNING id`,
    )
  ).rows[0].id;
  cleanStaffId = (
    await db.query<{ id: number }>(
      `INSERT INTO hr_staff(full_name, job_title, user_id) VALUES ('SYN موظف نظيف', 'منسق', NULL) RETURNING id`,
    )
  ).rows[0].id;

  draftContractId = (
    await db.query<{ id: number }>(
      `INSERT INTO hr_contracts(staff_id, contract_number, template_kind, title, start_date, compensation_kind, created_by)
       VALUES ($1, 'SYN-CON-1', 'support_staff', 'SYN مسودة عقد اختبار', '2026-12-01', 'salary', 'syn')
       RETURNING id`,
      [linkedStaffId],
    )
  ).rows[0].id;

  cleanPatientId = (
    await db.query<{ id: number }>(
      `INSERT INTO patients(patient_number, full_name) VALUES ('SYN-P-100', 'SYN مريض فارغ نظيف') RETURNING id`,
    )
  ).rows[0].id;
  blockedPatientId = (
    await db.query<{ id: number }>(
      `INSERT INTO patients(patient_number, full_name) VALUES ('SYN-P-200', 'SYN مريض بسجل مالي وسريري') RETURNING id`,
    )
  ).rows[0].id;

  await db.query(
    `INSERT INTO invoices(invoice_number, patient_id, status) VALUES ('SYN-INV-1', $1, 'open')`,
    [blockedPatientId],
  );

  cleanAppointmentId = (
    await db.query<{ id: number }>(
      `INSERT INTO appointments(patient_id, scheduled_date, scheduled_time, status)
       VALUES ($1, '2026-12-25', '10:00', 'booked') RETURNING id`,
      [blockedPatientId],
    )
  ).rows[0].id;
  blockedAppointmentId = (
    await db.query<{ id: number }>(
      `INSERT INTO appointments(patient_id, scheduled_date, scheduled_time, status, arrived_at)
       VALUES ($1, '2026-12-25', '11:00', 'arrived', NOW()) RETURNING id`,
      [blockedPatientId],
    )
  ).rows[0].id;

  cleanVisitId = (
    await db.query<{ id: number }>(
      `INSERT INTO visits(patient_id, patient_name, status)
       VALUES ($1, 'SYN مريض بسجل مالي وسريري', 'waiting') RETURNING id`,
      [blockedPatientId],
    )
  ).rows[0].id;
  signedVisitId = (
    await db.query<{ id: number }>(
      `INSERT INTO visits(patient_id, appointment_id, patient_name, status, signed_at)
       VALUES ($1, $2, 'SYN مريض بسجل مالي وسريري', 'done', NOW()) RETURNING id`,
      [blockedPatientId, blockedAppointmentId],
    )
  ).rows[0].id;

  cleanLabOrderId = (
    await db.query<{ id: number }>(
      `INSERT INTO lab_orders(patient_id, lab_name, work_type, status)
       VALUES ($1, 'SYN مختبر', 'SYN تاج زيركون', 'needed') RETURNING id`,
      [blockedPatientId],
    )
  ).rows[0].id;
  sentLabOrderId = (
    await db.query<{ id: number }>(
      `INSERT INTO lab_orders(patient_id, lab_name, work_type, status, cost_minor)
       VALUES ($1, 'SYN مختبر', 'SYN جسر مرسل', 'sent', 50000) RETURNING id`,
      [blockedPatientId],
    )
  ).rows[0].id;

  mock.session.mockResolvedValue(ownerSession);
  mock.revalidate.mockResolvedValue(ownerSession);
  mock.owner.mockResolvedValue(verifiedOwner);
}, 45000);

afterAll(async () => {
  await db?.close();
});

describe("Owner Trash 7-entity unified parity (synthetic)", () => {
  it("exposes all 7 modules, 39 entity policies, 7 live soft-trashable kinds, and 32 protected kinds", () => {
    expect(OWNER_TRASH_MODULES).toHaveLength(7);
    const allKinds = Object.keys(OWNER_RECORD_POLICY_CATALOG) as OwnerRecordEntityKind[];
    expect(allKinds).toHaveLength(39);
    expect(OWNER_TRASH_LIVE_MUTATION_KINDS).toEqual([
      "hr_contract",
      "hr_staff",
      "patient",
      "appointment",
      "visit",
      "lab_order",
      "user",
    ]);

    const liveKinds = allKinds.filter((k) => isLiveSoftTrashEnabledInMini(k));
    const protectedKinds = allKinds.filter((k) => !isLiveSoftTrashEnabledInMini(k));
    expect(liveKinds).toHaveLength(7);
    expect(protectedKinds).toHaveLength(32);
    for (const k of OWNER_TRASH_ELIGIBLE_KINDS) {
      expect(isLiveSoftTrashEnabledInMini(k)).toBe(true);
    }
    expect(isLiveSoftTrashEnabledInMini("user")).toBe(true);
    expect(isLiveSoftTrashEnabledInMini("invoice")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("payment")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("expense")).toBe(false);
    expect(isLiveSoftTrashEnabledInMini("audit_log")).toBe(false);
  });

  it("validates SQL aliases strictly to prevent SQL injection", () => {
    expect(() => sqlExcludeTrashedEntity("patient", "p.id; DROP TABLE patients;--")).toThrow();
    expect(() => sqlExcludeTrashedPatient("patients.patient_id")).toThrow();
    expect(sqlExcludeTrashedPatient("p.id")).toContain("item->>'entityId' = (p.id)::text");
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

  it("returns full policy catalog, backward-compatible draftContracts, and 7-entity candidates on GET", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.retentionDays).toBe(30);
    expect(data.autoPurge).toBe(false);
    expect(data.liveMutationKinds).toEqual([
      "hr_contract",
      "hr_staff",
      "patient",
      "appointment",
      "visit",
      "lab_order",
      "user",
    ]);
    expect(data.draftContracts).toEqual([
      expect.objectContaining({ id: draftContractId, contractNumber: "SYN-CON-1" }),
    ]);
    expect(data.candidates.staffProfiles).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cleanStaffId, fullName: "SYN موظف نظيف" })]),
    );
    expect(data.candidates.patients).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cleanPatientId, patientNumber: "SYN-P-100" })]),
    );
    expect(data.candidates.appointments).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cleanAppointmentId, status: "booked" })]),
    );
    expect(data.candidates.visits).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cleanVisitId, status: "waiting" })]),
    );
    expect(data.candidates.labOrders).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: cleanLabOrderId, status: "needed" })]),
    );
  });

  it("soft-trashes, hides via sqlExcludeTrashed*, and restores all 6 live entity kinds with audit rows", async () => {
    const cases = [
      {
        entityKind: "hr_contract" as const,
        entityId: draftContractId,
        checkActive: () => activeContracts(draftContractId),
        checkRowPreserved: () => db.query("SELECT id FROM hr_contracts WHERE id = $1", [draftContractId]),
        expectedTrashAction: "hr.contract.trash",
        expectedRestoreAction: "hr.contract.restore",
      },
      {
        entityKind: "hr_staff" as const,
        entityId: cleanStaffId,
        checkActive: () => activeStaff(cleanStaffId),
        checkRowPreserved: () => db.query("SELECT id FROM hr_staff WHERE id = $1", [cleanStaffId]),
        expectedTrashAction: "settings.update",
        expectedRestoreAction: "settings.update",
      },
      {
        entityKind: "patient" as const,
        entityId: cleanPatientId,
        checkActive: () => activePatients(cleanPatientId),
        checkRowPreserved: () => db.query("SELECT id, patient_number FROM patients WHERE id = $1", [cleanPatientId]),
        expectedTrashAction: "settings.update",
        expectedRestoreAction: "settings.update",
      },
      {
        entityKind: "appointment" as const,
        entityId: cleanAppointmentId,
        checkActive: () => activeAppointments(cleanAppointmentId),
        checkRowPreserved: () => db.query("SELECT id FROM appointments WHERE id = $1", [cleanAppointmentId]),
        expectedTrashAction: "settings.update",
        expectedRestoreAction: "settings.update",
      },
      {
        entityKind: "visit" as const,
        entityId: cleanVisitId,
        checkActive: () => activeVisits(cleanVisitId),
        checkRowPreserved: () => db.query("SELECT id FROM visits WHERE id = $1", [cleanVisitId]),
        expectedTrashAction: "settings.update",
        expectedRestoreAction: "settings.update",
      },
      {
        entityKind: "lab_order" as const,
        entityId: cleanLabOrderId,
        checkActive: () => activeLabOrders(cleanLabOrderId),
        checkRowPreserved: () => db.query("SELECT id FROM lab_orders WHERE id = $1", [cleanLabOrderId]),
        expectedTrashAction: "settings.update",
        expectedRestoreAction: "settings.update",
      },
    ];

    for (const c of cases) {
      const prevRes = await postJson({ operation: "preview", entityKind: c.entityKind, entityId: c.entityId });
      expect(prevRes.status).toBe(200);
      const prev = await prevRes.json();
      expect(prev).toMatchObject({
        entityKind: c.entityKind,
        entityId: c.entityId,
        eligible: true,
        liveMutationEnabled: true,
        readOnly: false,
        retentionDays: 30,
        autoPurge: false,
      });
      expect(prev.version).toBeTruthy();

      // Stale version must be refused (409)
      const staleRes = await postJson({
        operation: "trash",
        entityKind: c.entityKind,
        entityId: c.entityId,
        version: "stale-version-token",
        reason: `SYN اختبار نسخة قديمة ${c.entityKind}`,
      });
      expect(staleRes.status).toBe(409);

      // Trash succeeds
      const moveRes = await postJson({
        operation: "trash",
        entityKind: c.entityKind,
        entityId: c.entityId,
        version: prev.version,
        reason: `SYN نقل تجريبي ${c.entityKind}`,
      });
      expect(moveRes.status).toBe(200);
      const moved = await moveRes.json();
      expect(moved.entityKind).toBe(c.entityKind);
      expect(moved.entityId).toBe(c.entityId);

      // Hidden by sqlExcludeTrashed* while underlying DB row remains intact
      expect((await c.checkActive()).rows).toEqual([]);
      expect((await c.checkRowPreserved()).rows).toHaveLength(1);

      // Visible in GET activeItems
      const binDuring = await (await GET()).json();
      expect(binDuring.activeItems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            trashId: moved.trashId,
            entityKind: c.entityKind,
            entityId: c.entityId,
            windowStatus: "active",
          }),
        ]),
      );

      // Duplicate trash refused (409)
      const dupRes = await postJson({
        operation: "trash",
        entityKind: c.entityKind,
        entityId: c.entityId,
        version: prev.version,
        reason: `SYN تكرار ${c.entityKind}`,
      });
      expect(dupRes.status).toBe(409);

      // Expired override refused (409)
      const overrideRes = await postJson({
        operation: "restore",
        trashId: moved.trashId,
        reason: "SYN محاولة تجاوز المهلة",
        allowExpiredOverride: true,
      });
      expect(overrideRes.status).toBe(409);

      // Restore succeeds
      const restoreRes = await postJson({
        operation: "restore",
        trashId: moved.trashId,
        reason: `SYN استعادة ${c.entityKind}`,
      });
      expect(restoreRes.status).toBe(200);
      expect((await c.checkActive()).rows).toHaveLength(1);

      // Second restore of already-restored item refused (409)
      const secondRestore = await postJson({
        operation: "restore",
        trashId: moved.trashId,
        reason: "SYN استعادة مكررة",
      });
      expect(secondRestore.status).toBe(409);

      // Audit rows verified
      const auditRows = await db.query<{ action: string }>(
        "SELECT action FROM qa_audit WHERE entity_id = $1 AND entity = $2 ORDER BY id ASC",
        [c.entityId, c.entityKind],
      );
      expect(auditRows.rows.map((r) => r.action)).toEqual([
        c.expectedTrashAction,
        c.expectedRestoreAction,
      ]);
    }
  });

  it("blocks patient with visit/invoice, linked staff, arrived appointment, signed visit, and sent lab order (409)", async () => {
    const blockedCases = [
      { entityKind: "patient" as const, entityId: blockedPatientId, expectedBlocker: "patient_has_financial_history" },
      { entityKind: "hr_staff" as const, entityId: linkedStaffId, expectedBlocker: "staff_has_linked_account" },
      { entityKind: "appointment" as const, entityId: blockedAppointmentId, expectedBlocker: "appointment_already_arrived" },
      { entityKind: "visit" as const, entityId: signedVisitId, expectedBlocker: "visit_signed" },
      { entityKind: "lab_order" as const, entityId: sentLabOrderId, expectedBlocker: "lab_order_dispatched_or_closed" },
    ];

    for (const bc of blockedCases) {
      const prevRes = await postJson({ operation: "preview", entityKind: bc.entityKind, entityId: bc.entityId });
      expect(prevRes.status).toBe(200);
      const prev = await prevRes.json();
      expect(prev.eligible).toBe(false);
      expect(prev.liveMutationEnabled).toBe(true);
      expect(prev.blockers.map((b: { code: string }) => b.code)).toContain(bc.expectedBlocker);

      const moveRes = await postJson({
        operation: "trash",
        entityKind: bc.entityKind,
        entityId: bc.entityId,
        version: prev.version ?? "v1",
        reason: "SYN محاولة نقل سجل محمي بالروابط",
      });
      expect(moveRes.status).toBe(409);
    }
  });

  it("refuses expired restore window (409, autoPurge: false) while keeping the row intact", async () => {
    const prev = await (await postJson({ operation: "preview", entityKind: "patient", entityId: cleanPatientId })).json();
    const moved = await (
      await postJson({
        operation: "trash",
        entityKind: "patient",
        entityId: cleanPatientId,
        version: prev.version,
        reason: "SYN اختبار انتهاء المهلة",
      })
    ).json();

    // Backdate expiresAt in ledger to simulate > 30 days elapsed
    const { rows: [setting] } = await db.query<{ value: { version: number; items: Array<Record<string, unknown>> } }>(
      "SELECT value FROM hr_settings WHERE key = $1",
      [OWNER_HR_TRASH_SETTING_KEY],
    );
    const updatedItems = setting.value.items.map((item) =>
      item.trashId === moved.trashId
        ? { ...item, expiresAt: new Date(Date.now() - 86_400_000).toISOString() }
        : item,
    );
    await db.query("UPDATE hr_settings SET value = $2::jsonb WHERE key = $1", [
      OWNER_HR_TRASH_SETTING_KEY,
      JSON.stringify({ version: 1, items: updatedItems }),
    ]);

    const expiredRes = await postJson({
      operation: "restore",
      trashId: moved.trashId,
      reason: "SYN استعادة بعد المهلة",
    });
    expect(expiredRes.status).toBe(409);
    expect((await expiredRes.json()).code).toBe("restore_window_expired");
    // Row is NEVER auto-purged!
    expect((await db.query("SELECT id FROM patients WHERE id = $1", [cleanPatientId])).rows).toHaveLength(1);

    // Clean up for subsequent tests by restoring valid window and restoring item
    const fixedItems = updatedItems.map((item) =>
      item.trashId === moved.trashId
        ? { ...item, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }
        : item,
    );
    await db.query("UPDATE hr_settings SET value = $2::jsonb WHERE key = $1", [
      OWNER_HR_TRASH_SETTING_KEY,
      JSON.stringify({ version: 1, items: fixedItems }),
    ]);
    expect(
      (await postJson({ operation: "restore", trashId: moved.trashId, reason: "SYN تنظيف بعد الاختبار" })).status,
    ).toBe(200);
  });

  it("protects owner/admin user accounts and refuses payment/audit_log trash (409)", async () => {
    // Owner's own account -> explicit owner_account_protected blocker
    const ownerUserPrev = await postJson({ operation: "preview", entityKind: "user", entityId: ownerSession.userId });
    expect(ownerUserPrev.status).toBe(200);
    const ownerPreviewData = await ownerUserPrev.json();
    expect(ownerPreviewData).toMatchObject({
      entityKind: "user",
      entityId: ownerSession.userId,
      eligible: false,
      liveMutationEnabled: true,
      recommendedAlternative: "archive_deactivate",
    });
    expect(ownerPreviewData.blockers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "owner_account_protected",
          message: "حساب المالك المحمي مصون ولا يجوز حذفه أو تعطيله.",
        }),
      ]),
    );

    // Non-owner user account -> clean deactivate blocker pointing to /settings/users
    const otherUserPrev = await postJson({ operation: "preview", entityKind: "user", entityId: adminOnlySession.userId });
    expect(otherUserPrev.status).toBe(200);
    const otherUserData = await otherUserPrev.json();
    expect(otherUserData).toMatchObject({
      entityKind: "user",
      eligible: false,
      liveMutationEnabled: true,
      recommendedAlternative: "archive_deactivate",
    });
    expect(otherUserData.blockers[0]?.message).toContain("/settings/users");

    // Protected kinds preview & 409 on trash
    for (const [kind, expectedAlt] of [

      ["payment", "reverse_counter_entry"],
      ["audit_log", "protected_immutable"],
    ] as const) {
      const entityId = 1;
      const prev = await postJson({ operation: "preview", entityKind: kind, entityId });
      expect(prev.status).toBe(200);
      expect(await prev.json()).toMatchObject({
        entityKind: kind,
        eligible: false,
        liveMutationEnabled: false,
        recommendedAlternative: expectedAlt,
      });

      const refused = await postJson({
        operation: "trash",
        entityKind: kind,
        entityId,
        version: "v1",
        reason: `SYN محاولة نقل ${kind}`,
      });
      expect(refused.status).toBe(409);
    }
  });

  it("only hides unused disabled non-admin users; guards reactivation and HR linkage, restores inactive", async () => {
    const preview = async (id:number) => (await (await postJson({operation:"preview",entityKind:"user",entityId:id})).json());
    expect(await preview(15)).toMatchObject({eligible:false,blockers:expect.arrayContaining([expect.objectContaining({code:"user_active"})])});
    expect(await preview(16)).toMatchObject({eligible:false,blockers:expect.arrayContaining([expect.objectContaining({code:"user_has_history"})])});
    expect(await preview(17)).toMatchObject({eligible:false,blockers:expect.arrayContaining([expect.objectContaining({code:"user_has_history"})])});
    expect(await preview(18)).toMatchObject({eligible:false,blockers:expect.arrayContaining([expect.objectContaining({code:"user_has_history"})])});
    expect(await preview(19)).toMatchObject({eligible:false,blockers:expect.arrayContaining([expect.objectContaining({code:"user_has_history"})])});
    const stale=await preview(14);
    await db.query("UPDATE users SET display_name='SYN حساب معدّل' WHERE id=14");
    expect((await postJson({operation:"trash",entityKind:"user",entityId:14,version:stale.version,reason:"SYN stale preview"})).status).toBe(409);
    const clean=await preview(14);
    expect(clean).toMatchObject({eligible:true,version:expect.any(String)});
    const response=await postJson({operation:"trash",entityKind:"user",entityId:14,version:clean.version,reason:"SYN حساب زائد غير مستخدم"});
    expect(response.status).toBe(200);
    const moved=await response.json();
    expect((await db.query("SELECT id,is_active FROM users WHERE id=14")).rows).toEqual([{id:14,is_active:false}]);
    expect((await db.query(`SELECT id FROM users u WHERE id=14 AND ${sqlExcludeTrashedUser("u.id")}`)).rows).toHaveLength(0);
    await expect(db.query("UPDATE users SET is_active=TRUE WHERE id=14")).rejects.toThrow("owner_user_in_trash");
    await expect(db.query("DELETE FROM users WHERE id=14")).rejects.toThrow("owner_user_in_trash");
    await expect(db.query("INSERT INTO users(id,username,display_name) VALUES (99,'syn-unused','SYN duplicate')")).rejects.toThrow();
    await expect(db.query("UPDATE hr_staff SET user_id=14 WHERE id=$1",[cleanStaffId])).rejects.toThrow("owner_user_in_trash");
    const bin=await (await GET()).json();
    expect(bin.candidates.users.map((u:{id:number})=>u.id)).not.toContain(14);
    expect(bin.activeItems).toEqual(expect.arrayContaining([expect.objectContaining({entityKind:"user",entityId:14,trashId:moved.trashId})]));
    expect((await postJson({operation:"restore",trashId:moved.trashId,reason:"SYN استعادة حساب"})).status).toBe(200);
    expect((await db.query(`SELECT id,is_active FROM users u WHERE id=14 AND ${sqlExcludeTrashedUser("u.id")}`)).rows).toEqual([{id:14,is_active:false}]);
    await db.query("UPDATE users SET is_active=TRUE WHERE id=14");
    expect((await db.query("SELECT is_active FROM users WHERE id=14")).rows).toEqual([{is_active:true}]);
    await db.query("UPDATE users SET is_active=FALSE WHERE id=14");
  });

  it("rolls back if owner proof changes mid-transaction", async () => {
    const prev = await (await postJson({ operation: "preview", entityKind: "patient", entityId: cleanPatientId })).json();
    const auditBefore = await db.query("SELECT count(*)::int AS n FROM qa_audit");
    mock.owner
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce(verifiedOwner)
      .mockResolvedValueOnce({ ...verifiedOwner, authorizationFingerprint: "syn-fp-rotated" });

    const res = await postJson({
      operation: "trash",
      entityKind: "patient",
      entityId: cleanPatientId,
      version: prev.version,
      reason: "SYN دوران إثبات الملكية",
    });
    expect(res.status).toBe(403);
    expect((await activePatients(cleanPatientId)).rows).toHaveLength(1);
    expect((await db.query("SELECT count(*)::int AS n FROM qa_audit")).rows).toEqual(auditBefore.rows);
  });
});
