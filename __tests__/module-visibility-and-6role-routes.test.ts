import { beforeEach, describe, expect, it, vi } from "vitest";
import { moduleVisibilityRevision } from "../lib/module-visibility-revision";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  evaluateOwnerAuthorityForSession: vi.fn(),
  hasLiveReceptionPermission: vi.fn(),
  hasLiveStaffRolePermission: vi.fn(),
  usesSharedLocalDatabaseConnection: vi.fn(),
  ensureSchema: vi.fn(),
  insertAuditRow: vi.fn(),
  query: vi.fn(),
  txQuery: vi.fn(),
  getPatientFile: vi.fn(),
  updatePatient: vi.fn(),
  getInvoice: vi.fn(),
  listPaymentsByDate: vi.fn(),
  listPayrollPeriods: vi.fn(),
  getStaffDetail: vi.fn(),
  createSavedReport: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/owner-proof-runtime", () => ({
  evaluateOwnerAuthorityForSession: mocks.evaluateOwnerAuthorityForSession,
  resolveOwnerProofConfig: () => ({ kind: "unconfigured" }),
}));
vi.mock("@/lib/reception-permissions-server", () => ({
  hasLiveReceptionPermission: mocks.hasLiveReceptionPermission,
  receptionPermissionDenied: (key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
}));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mocks.hasLiveStaffRolePermission,
  staffRolePermissionDenied: (_role: string, key: string) =>
    new Response(JSON.stringify({ message: `denied:${key}` }), { status: 403 }),
  staffRolePermissionDeniedMessage: (_role: string, key: string) => `denied:${key}`,
}));
vi.mock("@/lib/transactions", () => ({
  withTransaction: async (_pool: unknown, fn: (client: { query: typeof mocks.txQuery }) => Promise<unknown>) =>
    fn({ query: mocks.txQuery }),
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  ensureSchema: mocks.ensureSchema,
  usesSharedLocalDatabaseConnection: mocks.usesSharedLocalDatabaseConnection,
  getPool: () => ({ query: mocks.query }),
  insertAuditRow: mocks.insertAuditRow,
  getPatientFile: mocks.getPatientFile,
  updatePatient: mocks.updatePatient,
  getInvoice: mocks.getInvoice,
  listPaymentsByDate: mocks.listPaymentsByDate,
  doctorOwnsPatient: vi.fn().mockResolvedValue(true),
  patientHasVisitToday: vi.fn().mockResolvedValue(true),
  findUserByUsername: vi.fn().mockResolvedValue({ id: 9, isActive: true, partyId: 2, permissions: {} }),
  getSettings: vi.fn().mockResolvedValue({}),
  recordAudit: vi.fn(),
  isPeriodLocked: vi.fn().mockResolvedValue(false),
  setInvoiceStatus: vi.fn(),
  getPlanPatientId: vi.fn().mockResolvedValue(1),
  getPlanCurrency: vi.fn().mockResolvedValue("YER"),
  addPlanItem: vi.fn(),
  updatePlanItem: vi.fn(),
  removePlanItem: vi.fn(),
  getService: vi.fn(),
  listServices: vi.fn().mockResolvedValue([]),
  priceServiceBatch: vi.fn(),
}));
vi.mock("@/lib/hr", () => ({
  canManageStaff: (role: string) => role === "admin",
  getStaffDetail: mocks.getStaffDetail,
}));
vi.mock("@/lib/hr-payroll", () => ({
  listPayrollPeriods: mocks.listPayrollPeriods,
  HrPayrollError: class extends Error {},
  getOrCreatePayrollPeriod: vi.fn(),
  closePayrollPeriod: vi.fn(),
}));
vi.mock("@/lib/patient-statement-build", () => ({
  loadPatientStatementDocument: vi.fn().mockResolvedValue({ patient: { id: 1 } }),
}));
vi.mock("@/lib/patient-statement-options", () => ({
  parsePatientStatementOptions: vi.fn().mockReturnValue({}),
  StatementInputError: class extends Error {},
}));
vi.mock("@/lib/saved-reports", () => ({
  SavedReportInputError: class extends Error {},
  createSavedReport: mocks.createSavedReport,
  listSavedReports: vi.fn().mockResolvedValue([]),
  getVisibleSavedReport: vi.fn().mockResolvedValue(null),
  updateSavedReport: vi.fn().mockResolvedValue(null),
  deleteSavedReport: vi.fn().mockResolvedValue(false),
  availableCopyName: vi.fn().mockResolvedValue("copy"),
  normalizeReportSection: vi.fn().mockReturnValue("operational"),
  normalizeSavedReportName: vi.fn().mockReturnValue("test"),
  normalizeSavedReportQuery: vi.fn().mockReturnValue({ reportId: "visits", queryString: "report=visits" }),
}));

import { GET as getModVis, PATCH as patchModVis } from "../app/api/staff-access/[id]/module-visibility/route";
import { PATCH as patchPatient } from "../app/api/patients/[id]/route";
import { GET as getStatement } from "../app/api/patients/[id]/statement/route";
import { GET as getInvoiceRoute } from "../app/api/invoices/[id]/route";
import { GET as getPayments, POST as postPayments } from "../app/api/payments/route";
import { POST as postPlanItem } from "../app/api/plans/[id]/items/route";
import { POST as postSavedReport } from "../app/api/reports/saved/route";
import { GET as getHrStaff } from "../app/api/hr/staff/[id]/route";
import { GET as getPayrollPeriods } from "../app/api/hr/payroll/periods/route";
import { POST as postServicePrices } from "../app/api/services/prices/route";

const ownerSession = { userId: 1, username: "owner", role: "admin", expiresAt: Date.now() + 60_000 };
const targetRow = { id: 5, role: "reception", is_active: true, permissions: '{"canCollectPayments":true}' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.usesSharedLocalDatabaseConnection.mockReturnValue(false);
  mocks.ensureSchema.mockResolvedValue(undefined);
  mocks.hasLiveReceptionPermission.mockResolvedValue(true);
  mocks.hasLiveStaffRolePermission.mockResolvedValue(true);
  mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({
    isVerifiedOwner: true,
    boundOwnerUserId: 1,
    authorizationFingerprint: "fp-owner-1",
    account: { displayName: "المالك" },
  });
});

describe("/api/staff-access/[id]/module-visibility route security", () => {
  it("rejects unauthenticated, non-owner, and self-targeting calls", async () => {
    mocks.requireSession.mockResolvedValueOnce(null);
    const r401 = await getModVis(new Request("http://t.invalid/api/staff-access/5/module-visibility"), {
      params: Promise.resolve({ id: "5" }),
    });
    expect(r401.status).toBe(401);

    mocks.requireSession.mockResolvedValueOnce(ownerSession);
    mocks.evaluateOwnerAuthorityForSession.mockResolvedValueOnce({
      isVerifiedOwner: false,
      boundOwnerUserId: null,
    });
    const r403 = await getModVis(new Request("http://t.invalid/api/staff-access/5/module-visibility"), {
      params: Promise.resolve({ id: "5" }),
    });
    expect(r403.status).toBe(403);

    mocks.requireSession.mockResolvedValueOnce(ownerSession);
    const rSelf = await getModVis(new Request("http://t.invalid/api/staff-access/1/module-visibility"), {
      params: Promise.resolve({ id: "1" }),
    });
    expect(rSelf.status).toBe(403);
  });

  it("writes moduleVisibility atomically with mandatory reason, optimistic revision, and audit row", async () => {
    const rev = moduleVisibilityRevision(targetRow)!;
    mocks.requireSession.mockResolvedValue(ownerSession);
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [targetRow] })
      .mockResolvedValueOnce({ rows: [{ id: 5 }] });

    // Missing reason -> 400
    const badReason = await patchModVis(
      new Request("http://t.invalid/api/staff-access/5/module-visibility", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: rev, visibility: { inventory: false }, reason: "   " }),
      }),
      { params: Promise.resolve({ id: "5" }) },
    );
    expect(badReason.status).toBe(400);

    // Valid write -> 200 + audit row with owner name & reason
    const ok = await patchModVis(
      new Request("http://t.invalid/api/staff-access/5/module-visibility", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revision: rev,
          visibility: { inventory: false, hr: false },
          reason: "تخصيص واجهة الاستقبال",
        }),
      }),
      { params: Promise.resolve({ id: "5" }) },
    );
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.staff.visibility.inventory).toBe(false);
    expect(body.staff.visibility.hr).toBe(false);
    expect(body.staff.visibility.patients).toBe(true);
    expect(mocks.insertAuditRow).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: "user.module-visibility.update",
        entity: "user",
        entityId: 5,
        actor: "owner",
      }),
    );
  });
});

describe("6-role server grant/deny enforcement on hardened routes", () => {
  it("blocks reception from clinical overwrites and unauthorized name edits on PATCH /api/patients/[id]", async () => {
    mocks.requireSession.mockResolvedValue({ userId: 5, username: "rec", role: "reception", expiresAt: Date.now() + 60_000 });
    mocks.getPatientFile.mockResolvedValue({
      patient: { id: 10, fullName: "اسم قديم", medicalAlert: "حساسية بنسلين", note: "ملاحظة سريرية", gender: "male" },
    });

    const clinicalAttempt = await patchPatient(
      new Request("http://t.invalid/api/patients/10", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ medicalAlert: "تغيير غير مصرح" }),
      }),
      { params: Promise.resolve({ id: "10" }) },
    );
    expect(clinicalAttempt.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key !== "canEditPatientName");
    const nameAttempt = await patchPatient(
      new Request("http://t.invalid/api/patients/10", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fullName: "اسم جديد" }),
      }),
      { params: Promise.resolve({ id: "10" }) },
    );
    expect(nameAttempt.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();
  });

  it("enforces live grant/deny on statement, invoices, payments, plans, reports/saved, HR, and service pricing", async () => {
    // 1. Statement denied for reception when canViewPatientPayments revoked
    mocks.requireSession.mockResolvedValue({ userId: 5, username: "rec", role: "reception", expiresAt: Date.now() + 60_000 });
    mocks.hasLiveReceptionPermission.mockResolvedValue(false);
    expect((await getStatement(new Request("http://t.invalid/api/patients/1/statement"), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);

    // 2. Saved reports POST denied for reception when canViewOperationalReports revoked
    expect(
      (
        await postSavedReport(
          new Request("http://t.invalid/api/reports/saved", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "تقرير", sectionId: "operational", reportId: "visits", queryString: "report=visits" }),
          }),
        )
      ).status,
    ).toBe(403);

    // 3. Plan clinical items POST blocked for reception (403)
    expect(
      (
        await postPlanItem(
          new Request("http://t.invalid/api/plans/1/items", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ serviceId: 1 }),
          }),
          { params: Promise.resolve({ id: "1" }) },
        )
      ).status,
    ).toBe(403);

    // 4. Cashier/Accountant/Admin denied GET /api/invoices/[id] when canViewInvoices revoked
    mocks.hasLiveStaffRolePermission.mockResolvedValue(false);
    for (const role of ["cashier", "accountant", "admin"] as const) {
      mocks.requireSession.mockResolvedValue({ userId: 9, username: `u_${role}`, role, expiresAt: Date.now() + 60_000 });
      expect(
        (await getInvoiceRoute(new Request("http://t.invalid/api/invoices/1"), { params: Promise.resolve({ id: "1" }) })).status,
      ).toBe(403);
    }

    // 5. Accountant denied GET /api/payments when canViewClinicFinance revoked
    mocks.requireSession.mockResolvedValue({ userId: 8, username: "acc", role: "accountant", expiresAt: Date.now() + 60_000 });
    expect((await getPayments(new Request("http://t.invalid/api/payments"))).status).toBe(403);

    // 6. Non-owner admin denied POST /api/payments, HR staff, payroll, and service pricing when revoked
    mocks.requireSession.mockResolvedValue({ userId: 2, username: "adm2", role: "admin", expiresAt: Date.now() + 60_000 });
    expect(
      (
        await postPayments(
          new Request("http://t.invalid/api/payments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ patientId: 1, amount: "100", currency: "YER" }),
          }),
        )
      ).status,
    ).toBe(403);
    expect((await getHrStaff(new Request("http://t.invalid/api/hr/staff/1"), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await getPayrollPeriods()).status).toBe(403);
    expect(
      (
        await postServicePrices(
          new Request("http://t.invalid/api/services/prices", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ entries: [] }),
          }),
        )
      ).status,
    ).toBe(403);
  });
});
