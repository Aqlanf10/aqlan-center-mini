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
  getClinicalVisit: vi.fn(),
  saveClinicalNotes: vi.fn(),
  patientWorkflow: vi.fn(),
  getSettings: vi.fn(),
  listUsers: vi.fn(),
  patientLedger: vi.fn(),
  listPatientPlans: vi.fn(),
  recordSettingsOwnedPayment: vi.fn(),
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
  getPool: () => ({
    query: mocks.query,
    connect: vi.fn().mockResolvedValue({ query: mocks.query, release: vi.fn() }),
  }),
  insertAuditRow: mocks.insertAuditRow,
  getPatientFile: mocks.getPatientFile,
  updatePatient: mocks.updatePatient,
  getInvoice: mocks.getInvoice,
  listPaymentsByDate: mocks.listPaymentsByDate,
  doctorOwnsPatient: vi.fn().mockResolvedValue(true),
  patientHasVisitToday: vi.fn().mockResolvedValue(true),
  findUserByUsername: vi.fn().mockResolvedValue({ id: 9, isActive: true, partyId: 2, permissions: {} }),
  getSettings: mocks.getSettings,
  getClinicalVisit: mocks.getClinicalVisit,
  saveClinicalNotes: mocks.saveClinicalNotes,
  patientWorkflow: mocks.patientWorkflow,
  recordAudit: vi.fn(),
  isPeriodLocked: vi.fn().mockResolvedValue(false),
  setInvoiceStatus: vi.fn(),
  getPlanPatientId: vi.fn().mockResolvedValue(1),
  getPlanCurrency: vi.fn().mockResolvedValue("YER"),
  addPlanItem: vi.fn(),
  updatePlanItem: vi.fn(),
  removePlanItem: vi.fn(),
  setPlanStatus: vi.fn(),
  getPlan: vi.fn(),
  recordPlanInstallment: vi.fn(),
  getService: vi.fn(),
  listServices: vi.fn().mockResolvedValue([]),
  priceServiceBatch: vi.fn(),
  listUsers: mocks.listUsers,
  patientLedger: mocks.patientLedger,
  listPatientPlans: mocks.listPatientPlans,
  patientReceiptRemainders: vi.fn().mockResolvedValue({}),
  patientReversedInstallmentRecoveries: vi.fn().mockResolvedValue([]),
  openingMinorsOf: () => ({ YER: 0, SAR: 0, USD: 0 }),
  getPaymentByIdempotencyKey: vi.fn().mockResolvedValue(null),
  recordSettingsOwnedPayment: mocks.recordSettingsOwnedPayment,
  recordPayment: vi.fn(),
  getPayment: vi.fn(),
  isPlanFundedByAgreement: vi.fn().mockResolvedValue(false),
  recordReversedInstallmentRecovery: vi.fn(),
  addVisitAddendum: vi.fn(),
  setVisitProcedures: vi.fn(),
  signClinicalVisit: vi.fn(),
  ClinicalPlanConflict: class extends Error {},
  ProcedurePriceRejected: class extends Error {},
  InventoryShortage: class extends Error {},
}));
vi.mock("@/lib/invoice-advance-allocation", () => ({
  readAvailableAdvancesForPatient: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/legacy-balance-arrangements-db", () => ({
  listLegacyBalanceArrangements: vi.fn().mockResolvedValue([]),
  listLegacyOpeningPositions: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/receipt-provenance-db", () => ({
  readReceiptProvenance: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/insurance-db", () => ({
  readPatientInsuranceSummary: vi.fn().mockResolvedValue({ byInvoice: {}, totalApprovedMinor: 0 }),
}));
vi.mock("@/lib/hr", () => ({
  canManageStaff: (role: string) => role === "admin",
  getStaffDetail: mocks.getStaffDetail,
}));
vi.mock("@/lib/hr-contracts-attendance", () => ({
  HrWorkforceMutationError: class extends Error { status = 400; },
  getWorkScheduleById: vi.fn().mockResolvedValue({ id: "1", name: "دوام صباحي" }),
  updateWorkSchedule: vi.fn().mockResolvedValue({ id: "1", name: "دوام محدث" }),
}));
vi.mock("@/lib/hr-payroll", () => ({
  listPayrollPeriods: mocks.listPayrollPeriods,
  HrPayrollError: class extends Error {},
  getOrCreatePayrollPeriod: vi.fn(),
  closePayrollPeriod: vi.fn(),
}));
vi.mock("@/lib/patient-statement-build", () => ({
  loadPatientStatementDocument: vi.fn().mockResolvedValue({
    patient: { id: 1, name: "Synthetic" },
    sections: [
      { title: "ملخص الحساب حسب العملة", columns: [], rows: [] },
      { title: "فاتورة INV-1 — 2026-12-23", columns: [], rows: [["خطة سرية", "11", "1", "500", "500"]] },
      { title: "قيمة الفاتورة INV-1", columns: [], rows: [["500", "0", "500"]] },
      { title: "الفواتير المرتبطة بالعلاج", columns: [], rows: [["INV-1"]] },
      { title: "الدفعات والاستردادات", columns: [], rows: [["RC-1"]] },
    ],
    notices: [],
    treatments: [],
  }),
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
import { GET as getLedger } from "../app/api/patients/[id]/ledger/route";
import { GET as getInvoiceRoute } from "../app/api/invoices/[id]/route";
import { GET as getPayments, POST as postPayments } from "../app/api/payments/route";
import { POST as postPlanItem } from "../app/api/plans/[id]/items/route";
import { PATCH as patchPlanStatus } from "../app/api/plans/[id]/route";
import { POST as postSavedReport } from "../app/api/reports/saved/route";
import { GET as getHrStaff } from "../app/api/hr/staff/[id]/route";
import { PATCH as patchHrSchedule, GET as getHrSchedule } from "../app/api/hr/schedules/[id]/route";
import { GET as getPayrollPeriods } from "../app/api/hr/payroll/periods/route";
import { POST as postServicePrices } from "../app/api/services/prices/route";
import { GET as getUsers } from "../app/api/users/route";
import * as hrSchedulesMod from "@/lib/hr-contracts-attendance";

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

// Independent PR795 authorization witnesses converted to strict denial/redaction tests after fixing.
import * as witnessDb from "@/lib/db";
import { PATCH as witnessPatchItem, DELETE as witnessDeleteItem } from "../app/api/plans/[id]/items/route";
describe("independent PR795 authorization witnesses (converted to strict denial assertions)", () => {
  it("witness #1 fixed: reception viewing financial agreement alone is denied adding, editing, removing clinical plan items and changing plan status", async () => {
    mocks.requireSession.mockResolvedValue({userId: 5, username: "syn_rec_a", role: "reception", expiresAt: Date.now()+60000});
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s: unknown, key: string) => key === "canViewPlans");
    vi.mocked(witnessDb.getService).mockResolvedValue({id: 1, name: "Synthetic", category: "test", priceMinor: 100} as any);
    vi.mocked(witnessDb.addPlanItem).mockResolvedValue({ok:true,totalMinor:100});
    vi.mocked(witnessDb.updatePlanItem).mockResolvedValue({ok:true});
    vi.mocked(witnessDb.removePlanItem).mockResolvedValue({ok:true});
    vi.mocked(witnessDb.setPlanStatus).mockResolvedValue("ok");
    const ctx = {params: Promise.resolve({id:"1"})};
    const req=(method:string,body:object)=>new Request("http://t.invalid/api/plans/1/items",{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    expect((await postPlanItem(req("POST",{serviceId:1, toothCode:11, note:"synthetic clinical note"}),ctx)).status).toBe(403);
    expect((await witnessPatchItem(req("PATCH",{itemId:1,note:"changed clinical note"}),ctx)).status).toBe(403);
    expect((await witnessDeleteItem(new Request("http://t.invalid/api/plans/1/items?itemId=1",{method:"DELETE"}),ctx)).status).toBe(403);
    expect((await patchPlanStatus(new Request("http://t.invalid/api/plans/1",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({status:"cancelled",reason:"unauth"})}),ctx)).status).toBe(403);
    expect(witnessDb.addPlanItem).not.toHaveBeenCalled();
    expect(witnessDb.updatePlanItem).not.toHaveBeenCalled();
    expect(witnessDb.removePlanItem).not.toHaveBeenCalled();
    expect(witnessDb.setPlanStatus).not.toHaveBeenCalled();
  });

  it("witness #2 fixed: reception PATCH strictly separates canAddPatient, canEditPatient, and canEditPatientName and always blocks clinical fields", async () => {
    mocks.requireSession.mockResolvedValue({userId:5, username:"syn_rec_a", role:"reception", expiresAt:Date.now()+60000});
    const patient={id:10,fullName:"Synthetic Patient",phone:"700000000",address:"صنعاء",patientNumber:"SYN-10",medicalAlert:"حساسية بنسلين",note:"original",gender:"male"};
    mocks.getPatientFile.mockResolvedValue({patient});
    mocks.updatePatient.mockImplementation(async (_id: number, data: Record<string, unknown>) => ({ ...patient, ...data }));

    const sendPatch = (body: object) =>
      patchPatient(
        new Request("http://t.invalid/api/patients/10", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: "10" }) },
      );

    // (a) canViewPatients + canAddPatient (NO canEditPatient, NO canEditPatientName) -> { phone } MUST return 403!
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients"||key==="canAddPatient");
    const addOnlyPhone = await sendPatch({ phone: "711111111" });
    expect(addOnlyPhone.status).toBe(403);
    expect(await addOnlyPhone.json()).toEqual({ message: "denied:canEditPatient" });
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    // (b) canViewPatients + canEditPatientName (NO canEditPatient) -> { fullName } returns 200, { phone } returns 403!
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients"||key==="canEditPatientName");
    const nameOk = await sendPatch({ fullName: "اسم جديد معتمد" });
    expect(nameOk.status).toBe(200);
    expect(mocks.updatePatient).toHaveBeenCalledTimes(1);
    mocks.updatePatient.mockClear();

    const phoneDeniedWithNameGrant = await sendPatch({ phone: "711111111" });
    expect(phoneDeniedWithNameGrant.status).toBe(403);
    expect(await phoneDeniedWithNameGrant.json()).toEqual({ message: "denied:canEditPatient" });
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    // (c) canViewPatients + canEditPatient (NO canEditPatientName) -> { phone, address } returns 200,
    //     while { fullName } returns 403 AND { note } / { medicalAlert } STILL return 403!
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients"||key==="canEditPatient");
    const contactOk = await sendPatch({ phone: "777123456", address: "حدة - صنعاء" });
    expect(contactOk.status).toBe(200);
    expect(mocks.updatePatient).toHaveBeenCalledTimes(1);
    mocks.updatePatient.mockClear();

    const nameDeniedWithEditGrant = await sendPatch({ fullName: "محاولة تغيير اسم" });
    expect(nameDeniedWithEditGrant.status).toBe(403);
    expect(await nameDeniedWithEditGrant.json()).toEqual({ message: "denied:canEditPatientName" });
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    const noteDeniedWithEditGrant = await sendPatch({ note: "ملاحظة سريرية مخالفة" });
    expect(noteDeniedWithEditGrant.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    const alertDeniedWithEditGrant = await sendPatch({ medicalAlert: "تغيير تنبيه طبي" });
    expect(alertDeniedWithEditGrant.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    // (d) canViewPatients only (canEditPatient=false, canEditPatientName=false) -> PATCH returns 403!
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients");
    const viewOnlyPhone = await sendPatch({ phone: "711111111" });
    expect(viewOnlyPhone.status).toBe(403);
    const viewOnlyName = await sendPatch({ fullName: "اسم محجوب" });
    expect(viewOnlyName.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();
  });
});

import { GET as witnessClinical, POST as witnessClinicalPost } from "../app/api/visits/[id]/clinical/route";
import { GET as witnessWorkflow } from "../app/api/patients/[id]/workflow/route";
describe("independent clinical and financial read witnesses (converted to strict denial/redaction assertions)", () => {
  it("witness #3 fixed: reception is denied GET /api/visits/[id]/clinical regardless of permissions", async () => {
    mocks.requireSession.mockResolvedValue({userId:5, username:"syn_rec", role:"reception", expiresAt:Date.now()+60000});
    mocks.hasLiveReceptionPermission.mockResolvedValue(false);
    mocks.getClinicalVisit.mockResolvedValue({id:1,patientId:1,diagnosis:"SYNTHETIC diagnosis",totalMinor:4321,procedures:[]});
    const res=await witnessClinical(new Request("http://t.invalid/api/visits/1/clinical"),{params:Promise.resolve({id:"1"})});
    expect(res.status).toBe(403);
    expect(mocks.getClinicalVisit).not.toHaveBeenCalled();
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("SYNTHETIC diagnosis");
    expect(JSON.stringify(body)).not.toContain("4321");
  });

  it("witness #4 fixed: assistant with clinical-read grant but no financial-context grant receives clinical data with procedure prices and total redacted", async () => {
    mocks.requireSession.mockResolvedValue({userId:6, username:"syn_assist", role:"assistant", expiresAt:Date.now()+60000});
    mocks.hasLiveStaffRolePermission.mockImplementation(async(_s:unknown,key:string)=>key==="canViewClinicalRecord"||key==="canViewPatients");
    mocks.getClinicalVisit.mockResolvedValue({id:1,patientId:1,arrivedAt:new Date().toISOString(),diagnosis:"clinical ok",totalMinor:4321,procedures:[{serviceName:"Cleaning",unitPriceMinor:4321,totalMinor:4321}]});
    const res=await witnessClinical(new Request("http://t.invalid/api/visits/1/clinical"),{params:Promise.resolve({id:"1"})});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.diagnosis).toBe("clinical ok");
    expect(body.totalMinor).toBeNull();
    expect(body.procedures[0].unitPriceMinor).toBeNull();
    expect(body.procedures[0].totalMinor).toBeNull();
    expect(JSON.stringify(body)).not.toContain("4321");
  });

  it("witness #5 fixed: doctor individual payment/plan deny strips workflow financial balance and activePlans monetary fields", async () => {
    mocks.requireSession.mockResolvedValue({userId:9, username:"syn_doc", role:"doctor", partyId:2, expiresAt:Date.now()+60000});
    vi.mocked(witnessDb.findUserByUsername).mockResolvedValue({id:9,isActive:true,partyId:2,permissions:{canViewPatientPayments:false,canViewPlans:false}} as any);
    mocks.getSettings.mockResolvedValue({"workflow.doctor_financial_view":"false"});
    mocks.patientWorkflow.mockResolvedValue({patient:{id:1},plannedVisits:[],activePlans:[{id:10,title:"Plan A",totalMinor:999,remainingMinor:555,overdueMinor:33}],financial:{dueMinor:123},assessmentCases:[],legacyCases:[]});
    const res=await witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"),{params:Promise.resolve({id:"1"})});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.financial).toBeNull();
    expect(body.canSeeFinancial).toBe(false);
    expect(body.activePlans).toEqual([]);
    expect(JSON.stringify(body)).not.toMatch(/999|555|123/);

    // When canViewPlans=true but canViewPatientPayments=false (even with global switch=true), clinical plan stays visible with money strictly redacted
    vi.mocked(witnessDb.findUserByUsername).mockResolvedValue({id:9,isActive:true,partyId:2,permissions:{canViewPatientPayments:false,canViewPlans:true}} as any);
    mocks.getSettings.mockResolvedValue({"workflow.doctor_financial_view":"true"});
    const res2=await witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"),{params:Promise.resolve({id:"1"})});
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.financial).toBeNull();
    expect(body2.canSeeFinancial).toBe(false);
    expect(body2.activePlans).toHaveLength(1);
    expect(body2.activePlans[0]).toMatchObject({id:10,title:"Plan A",totalMinor:null,remainingMinor:null,overdueMinor:null});
    expect(JSON.stringify(body2)).not.toMatch(/999|555|123/);
  });

  it("witness #6 fixed: non-owner admin denied canViewPatients gets 403 and denied canViewPatientPayments gets redacted workflow balance and plan amounts", async () => {
    mocks.requireSession.mockResolvedValue({userId:8,username:"syn_admin",role:"admin",expiresAt:Date.now()+60000});
    mocks.evaluateOwnerAuthorityForSession.mockResolvedValue({isVerifiedOwner:false});
    mocks.hasLiveStaffRolePermission.mockResolvedValue(false);
    mocks.getSettings.mockResolvedValue({});
    mocks.patientWorkflow.mockResolvedValue({patient:{id:1},plannedVisits:[],activePlans:[{id:20,title:"Plan B",totalMinor:888,remainingMinor:444,overdueMinor:22}],financial:{dueMinor:123},assessmentCases:[],legacyCases:[]});
    const resDenied=await witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"),{params:Promise.resolve({id:"1"})});
    expect(resDenied.status).toBe(403);
    expect(mocks.patientWorkflow).not.toHaveBeenCalled();

    // When canViewPatients=true & canViewPlans=true, but canViewPatientPayments=false -> 200 with financial:null & redacted plan money
    mocks.hasLiveStaffRolePermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients"||key==="canViewPlans");
    const resRedacted=await witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"),{params:Promise.resolve({id:"1"})});
    expect(resRedacted.status).toBe(200);
    const body = await resRedacted.json();
    expect(body.financial).toBeNull();
    expect(body.canSeeFinancial).toBe(false);
    expect(body.activePlans[0]).toMatchObject({id:20,title:"Plan B",totalMinor:null,remainingMinor:null,overdueMinor:null});
    expect(JSON.stringify(body)).not.toMatch(/888|444|123/);
  });

  it("additional Dot source-review fixes: non-owner admin HR schedules PATCH/GET and cashier/accountant statement invoice separation", async () => {
    // HR schedules PATCH & GET require canManageHrStaff / canViewHrDirectory for non-owner admin
    mocks.requireSession.mockResolvedValue({userId:8,username:"syn_admin",role:"admin",expiresAt:Date.now()+60000});
    mocks.hasLiveStaffRolePermission.mockResolvedValue(false);
    vi.mocked(hrSchedulesMod.updateWorkSchedule).mockClear();
    const deniedPatch = await patchHrSchedule(
      new Request("http://t.invalid/api/hr/schedules/1", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "معدل" }) }),
      { params: Promise.resolve({ id: "1" }) },
    );
    expect(deniedPatch.status).toBe(403);
    expect(hrSchedulesMod.updateWorkSchedule).not.toHaveBeenCalled();

    const deniedGet = await getHrSchedule(
      new Request("http://t.invalid/api/hr/schedules/1"),
      { params: Promise.resolve({ id: "1" }) },
    );
    expect(deniedGet.status).toBe(403);

    mocks.hasLiveStaffRolePermission.mockImplementation(async (_s: unknown, key: string) => key === "canManageHrStaff" || key === "canViewHrDirectory");
    const okPatch = await patchHrSchedule(
      new Request("http://t.invalid/api/hr/schedules/1", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "معدل" }) }),
      { params: Promise.resolve({ id: "1" }) },
    );
    expect(okPatch.status).toBe(200);
    expect(hrSchedulesMod.updateWorkSchedule).toHaveBeenCalledTimes(1);

    // Cashier & Accountant: viewPatientLedger=true + canViewInvoices=false strips invoice sections from statement
    for (const role of ["cashier", "accountant"] as const) {
      mocks.requireSession.mockResolvedValue({
        userId: role === "cashier" ? 11 : 12,
        username: `syn_${role}`,
        role,
        financeAccess: { viewPatientLedger: true },
        expiresAt: Date.now() + 60_000,
      });
      mocks.hasLiveStaffRolePermission.mockImplementation(async (_s: unknown, key: string) => key !== "canViewInvoices");
      const stmtRes = await getStatement(new Request("http://t.invalid/api/patients/1/statement?type=full"), { params: Promise.resolve({ id: "1" }) });
      expect(stmtRes.status).toBe(200);
      const stmtBody = await stmtRes.json();
      expect(stmtBody.invoicesRedacted).toBe(true);
      const titles = (stmtBody.sections as { title: string }[]).map((s) => s.title);
      expect(titles).toContain("ملخص الحساب حسب العملة");
      expect(titles).toContain("الدفعات والاستردادات");
      expect(titles.some((t) => t.startsWith("فاتورة ") || t.startsWith("قيمة الفاتورة ") || t === "الفواتير المرتبطة بالعلاج")).toBe(false);
    }
  });
});

describe("per-role live revocation and concurrent/interleaved session isolation across ALL SIX ROLES", () => {
  type SessionStub = {
    userId: number;
    username: string;
    role: "admin" | "reception" | "doctor" | "assistant" | "cashier" | "accountant";
    partyId?: number;
    canCollectPayments?: boolean;
    financeAccess?: Record<string, boolean>;
    expiresAt: number;
  };

  async function asSession<T>(session: SessionStub, fn: () => Promise<T>): Promise<T> {
    mocks.requireSession.mockResolvedValue(session);
    return fn();
  }

  it("1. Owner vs Non-Owner Admin: revoking canManageUsers, canViewPatientPayments, canManageHrStaff blocks/redacts Non-Owner Admin immediately while Owner retains full access", async () => {
    const owner: SessionStub = { userId: 1, username: "syn_owner", role: "admin", expiresAt: Date.now() + 60_000 };
    const subAdmin: SessionStub = { userId: 2, username: "syn_subadmin", role: "admin", expiresAt: Date.now() + 60_000 };

    const grants: Record<number, Record<string, boolean>> = {
      1: { canManageUsers: true, canViewPatients: true, canViewPlans: true, canViewPatientPayments: true, canManageHrStaff: true, canViewInvoices: true },
      2: { canManageUsers: true, canViewPatients: true, canViewPlans: true, canViewPatientPayments: true, canManageHrStaff: true, canViewInvoices: true },
    };

    mocks.evaluateOwnerAuthorityForSession.mockImplementation(async (s: SessionStub) => ({
      isVerifiedOwner: s.userId === 1,
      boundOwnerUserId: 1,
    }));
    mocks.hasLiveStaffRolePermission.mockImplementation(async (s: SessionStub, key: string) =>
      s.userId === 1 ? true : grants[s.userId]?.[key] === true,
    );
    mocks.listUsers.mockResolvedValue([{ id: 1, username: "syn_owner" }, { id: 2, username: "syn_subadmin" }]);
    mocks.getStaffDetail.mockResolvedValue({ id: 1, fullName: "موظف تجريبي" });
    mocks.getSettings.mockResolvedValue({});
    mocks.patientWorkflow.mockResolvedValue({
      patient: { id: 1 },
      plannedVisits: [],
      activePlans: [{ id: 10, title: "Plan Admin", totalMinor: 5000, remainingMinor: 2500, overdueMinor: 500 }],
      financial: { dueMinor: 2500 },
      assessmentCases: [],
      legacyCases: [],
    });

    // Baseline: both Owner and Non-Owner Admin succeed
    expect((await asSession(owner, () => getUsers())).status).toBe(200);
    expect((await asSession(subAdmin, () => getUsers())).status).toBe(200);
    expect((await asSession(subAdmin, () => getHrStaff(new Request("http://t.invalid/api/hr/staff/1"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(200);

    // Live revocation on Non-Owner Admin ONLY
    grants[2].canManageUsers = false;
    grants[2].canManageHrStaff = false;
    grants[2].canViewPatientPayments = false;

    // Interleaved requests: Non-Owner Admin immediately blocked/redacted, Owner completely unaffected
    expect((await asSession(subAdmin, () => getUsers())).status).toBe(403);
    expect((await asSession(owner, () => getUsers())).status).toBe(200);

    expect((await asSession(subAdmin, () => getHrStaff(new Request("http://t.invalid/api/hr/staff/1"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(403);
    expect((await asSession(owner, () => getHrStaff(new Request("http://t.invalid/api/hr/staff/1"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(200);

    const subWorkflowRes = await asSession(subAdmin, () =>
      witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }),
    );
    expect(subWorkflowRes.status).toBe(200);
    const subWorkflow = await subWorkflowRes.json();
    expect(subWorkflow.financial).toBeNull();
    expect(subWorkflow.canSeeFinancial).toBe(false);
    expect(subWorkflow.activePlans[0]).toMatchObject({ id: 10, totalMinor: null, remainingMinor: null });

    const ownerWorkflowRes = await asSession(owner, () =>
      witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }),
    );
    expect(ownerWorkflowRes.status).toBe(200);
    const ownerWorkflow = await ownerWorkflowRes.json();
    expect(ownerWorkflow.financial).toEqual({ dueMinor: 2500 });
    expect(ownerWorkflow.canSeeFinancial).toBe(true);
    expect(ownerWorkflow.activePlans[0]).toMatchObject({ id: 10, totalMinor: 5000, remainingMinor: 2500 });

    expect((await asSession(subAdmin, () => getStatement(new Request("http://t.invalid/api/patients/1/statement"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(403);
    expect((await asSession(owner, () => getStatement(new Request("http://t.invalid/api/patients/1/statement"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(200);
  });

  it("2. Reception A vs Reception B: independent canEditPatient, canEditPatientName, canCollectPayments, and canViewOperationalReports with live revocation isolation", async () => {
    const recA: SessionStub = { userId: 51, username: "syn_rec_a", role: "reception", canCollectPayments: true, expiresAt: Date.now() + 60_000 };
    const recB: SessionStub = { userId: 52, username: "syn_rec_b", role: "reception", canCollectPayments: true, expiresAt: Date.now() + 60_000 };

    const grants: Record<number, Record<string, boolean>> = {
      51: {
        canViewPatients: true,
        canAddPatient: true,
        canEditPatient: true,
        canEditPatientName: false,
        canCollectPayments: true,
        canViewOperationalReports: true,
      },
      52: {
        canViewPatients: true,
        canAddPatient: true,
        canEditPatient: false,
        canEditPatientName: true,
        canCollectPayments: true,
        canViewOperationalReports: true,
      },
    };

    mocks.hasLiveReceptionPermission.mockImplementation(async (s: SessionStub, key: string) => grants[s.userId]?.[key] === true);
    const patient = { id: 10, fullName: "مريض تجريبي", phone: "700000000", address: "صنعاء", patientNumber: "SYN-10", medicalAlert: null, note: null, gender: "male" };
    mocks.getPatientFile.mockResolvedValue({ patient });
    mocks.updatePatient.mockImplementation(async (_id: number, data: Record<string, unknown>) => ({ ...patient, ...data }));
    mocks.createSavedReport.mockResolvedValue({ id: 77, name: "تقرير تشغيل" });
    mocks.getSettings.mockResolvedValue({});
    mocks.recordSettingsOwnedPayment.mockResolvedValue({ payment: { id: 101, receiptNumber: "RC-101", amountMinor: 100, currency: "YER" }, replayed: false });

    const patch = (body: object) =>
      patchPatient(
        new Request("http://t.invalid/api/patients/10", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: "10" }) },
      );

    // Interleaved: A edits phone (200) but denied name (403); B edits name (200) but denied phone (403) despite canAddPatient=true
    expect((await asSession(recA, () => patch({ phone: "771111111" }))).status).toBe(200);
    expect((await asSession(recB, () => patch({ phone: "772222222" }))).status).toBe(403);
    expect((await asSession(recB, () => patch({ fullName: "اسم محدث" }))).status).toBe(200);
    expect((await asSession(recA, () => patch({ fullName: "اسم غير مصرح" }))).status).toBe(403);

    // Live revocation on Reception A (canEditPatient, canCollectPayments, canViewOperationalReports); grant canEditPatient to Reception B
    grants[51].canEditPatient = false;
    grants[51].canCollectPayments = false;
    grants[51].canViewOperationalReports = false;
    recA.canCollectPayments = false;
    grants[52].canEditPatient = true;

    // Interleaved post-revocation: A immediately gets 403 across all 3 endpoints while B continues getting 200/201
    expect((await asSession(recA, () => patch({ phone: "773333333" }))).status).toBe(403);
    expect((await asSession(recB, () => patch({ phone: "774444444" }))).status).toBe(200);

    const saveReportReq = () =>
      postSavedReport(
        new Request("http://t.invalid/api/reports/saved", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "تقرير", sectionId: "operational", reportId: "visits", queryString: "report=visits" }),
        }),
      );
    expect((await asSession(recA, saveReportReq)).status).toBe(403);
    expect((await asSession(recB, saveReportReq)).status).toBe(201);

    const collectReq = () =>
      postPayments(
        new Request("http://t.invalid/api/payments", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "syn-rec-b-payment-0001",
          },
          body: JSON.stringify({ patientId: 1, amount: "100", currency: "YER" }),
        }),
      );
    expect((await asSession(recA, collectReq)).status).toBe(403);
    expect((await asSession(recB, collectReq)).status).toBe(201);
  });

  it("3. Doctor A vs Doctor B: revoking canViewPatientPayments / canEditPlans / canViewPlans blocks & redacts Doctor A while Doctor B stays unaffected", async () => {
    const docA: SessionStub = { userId: 61, username: "syn_doc_a", role: "doctor", partyId: 2, expiresAt: Date.now() + 60_000 };
    const docB: SessionStub = { userId: 62, username: "syn_doc_b", role: "doctor", partyId: 3, expiresAt: Date.now() + 60_000 };

    const docPerms: Record<string, Record<string, boolean>> = {
      syn_doc_a: { canViewPatientPayments: true, canViewPlans: true, canEditPlans: true },
      syn_doc_b: { canViewPatientPayments: true, canViewPlans: true, canEditPlans: true },
    };

    vi.mocked(witnessDb.findUserByUsername).mockImplementation(async (username: string) => ({
      id: username === "syn_doc_a" ? 61 : 62,
      username,
      isActive: true,
      partyId: username === "syn_doc_a" ? 2 : 3,
      permissions: docPerms[username] ?? {},
    }) as any);
    mocks.hasLiveStaffRolePermission.mockImplementation(async (s: SessionStub, key: string) => docPerms[s.username]?.[key] === true);
    mocks.getSettings.mockResolvedValue({ "workflow.doctor_financial_view": "true" });
    mocks.patientWorkflow.mockResolvedValue({
      patient: { id: 1 },
      plannedVisits: [],
      activePlans: [{ id: 10, title: "خطة تقويم", totalMinor: 9000, remainingMinor: 4000, overdueMinor: 1000 }],
      financial: { dueMinor: 4000 },
      assessmentCases: [],
      legacyCases: [],
    });
    vi.mocked(witnessDb.getService).mockResolvedValue({ id: 1, name: "حشوة", category: "restorative", priceMinor: 500 } as any);
    vi.mocked(witnessDb.addPlanItem).mockResolvedValue({ ok: true, totalMinor: 9500 });

    // Revoke financial view & plan edits on Doctor A ONLY
    docPerms.syn_doc_a.canViewPatientPayments = false;
    docPerms.syn_doc_a.canEditPlans = false;

    const wfA = await (await asSession(docA, () => witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }))).json();
    const wfB = await (await asSession(docB, () => witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }))).json();

    expect(wfA.financial).toBeNull();
    expect(wfA.canSeeFinancial).toBe(false);
    expect(wfA.activePlans[0]).toMatchObject({ id: 10, totalMinor: null, remainingMinor: null });

    expect(wfB.financial).toEqual({ dueMinor: 4000 });
    expect(wfB.canSeeFinancial).toBe(true);
    expect(wfB.activePlans[0]).toMatchObject({ id: 10, totalMinor: 9000, remainingMinor: 4000 });

    // Interleaved plan write: Doctor A gets 403, Doctor B gets 201
    vi.mocked(witnessDb.addPlanItem).mockClear();
    const addPlanItemReq = () =>
      postPlanItem(
        new Request("http://t.invalid/api/plans/1/items", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ serviceId: 1, toothCode: 14 }),
        }),
        { params: Promise.resolve({ id: "1" }) },
      );
    expect((await asSession(docA, addPlanItemReq)).status).toBe(403);
    expect(witnessDb.addPlanItem).not.toHaveBeenCalled();
    expect((await asSession(docB, addPlanItemReq)).status).toBe(201);
    expect(witnessDb.addPlanItem).toHaveBeenCalledTimes(1);

    // Revoke canViewPlans on Doctor A -> activePlans becomes empty for A while B still sees full plan
    docPerms.syn_doc_a.canViewPlans = false;
    const wfA2 = await (await asSession(docA, () => witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }))).json();
    const wfB2 = await (await asSession(docB, () => witnessWorkflow(new Request("http://t.invalid/api/patients/1/workflow"), { params: Promise.resolve({ id: "1" }) }))).json();
    expect(wfA2.activePlans).toEqual([]);
    expect(wfB2.activePlans).toHaveLength(1);
    expect(wfB2.activePlans[0].totalMinor).toBe(9000);
  });

  it("4. Assistant A vs Assistant B: revoking canViewVisitFinancialContext strips totalMinor & unitPriceMinor on GET and POST clinical while Assistant B keeps financial context", async () => {
    const asstA: SessionStub = { userId: 71, username: "syn_asst_a", role: "assistant", expiresAt: Date.now() + 60_000 };
    const asstB: SessionStub = { userId: 72, username: "syn_asst_b", role: "assistant", expiresAt: Date.now() + 60_000 };

    const grants: Record<number, Record<string, boolean>> = {
      71: { canViewPatients: true, canViewClinicalRecord: true, canDocumentClinicalVisit: true, canViewVisitFinancialContext: true },
      72: { canViewPatients: true, canViewClinicalRecord: true, canDocumentClinicalVisit: true, canViewVisitFinancialContext: true },
    };

    mocks.hasLiveStaffRolePermission.mockImplementation(async (s: SessionStub, key: string) => grants[s.userId]?.[key] === true);
    const clinicalVisit = {
      id: 1,
      patientId: 1,
      doctorId: 2,
      arrivedAt: new Date().toISOString(),
      diagnosis: "تسوس سطحي",
      totalMinor: 4321,
      procedures: [{ serviceId: 1, serviceName: "تنظيف", unitPriceMinor: 4321, totalMinor: 4321 }],
    };
    mocks.getClinicalVisit.mockResolvedValue(clinicalVisit);
    mocks.saveClinicalNotes.mockResolvedValue(true);

    // Revoke canViewVisitFinancialContext on Assistant A ONLY
    grants[71].canViewVisitFinancialContext = false;

    // Interleaved GET /api/visits/1/clinical
    const getA = await asSession(asstA, () => witnessClinical(new Request("http://t.invalid/api/visits/1/clinical"), { params: Promise.resolve({ id: "1" }) }));
    const getB = await asSession(asstB, () => witnessClinical(new Request("http://t.invalid/api/visits/1/clinical"), { params: Promise.resolve({ id: "1" }) }));
    expect(getA.status).toBe(200);
    expect(getB.status).toBe(200);
    const bodyGetA = await getA.json();
    const bodyGetB = await getB.json();
    expect(bodyGetA.totalMinor).toBeNull();
    expect(bodyGetA.procedures[0].unitPriceMinor).toBeNull();
    expect(JSON.stringify(bodyGetA)).not.toContain("4321");
    expect(bodyGetB.totalMinor).toBe(4321);
    expect(bodyGetB.procedures[0].unitPriceMinor).toBe(4321);

    // Interleaved POST /api/visits/1/clinical (saving notes without changing doctor/procedures)
    const postReq = () =>
      witnessClinicalPost(
        new Request("http://t.invalid/api/visits/1/clinical", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ doctorId: 2, diagnosis: "تسوس سطحي محدث" }),
        }),
        { params: Promise.resolve({ id: "1" }) },
      );
    const postA = await asSession(asstA, postReq);
    const postB = await asSession(asstB, postReq);
    expect(postA.status).toBe(200);
    expect(postB.status).toBe(200);
    const bodyPostA = await postA.json();
    const bodyPostB = await postB.json();
    expect(bodyPostA.totalMinor).toBeNull();
    expect(bodyPostA.procedures[0].unitPriceMinor).toBeNull();
    expect(JSON.stringify(bodyPostA)).not.toContain("4321");
    expect(bodyPostB.totalMinor).toBe(4321);
    expect(bodyPostB.procedures[0].unitPriceMinor).toBe(4321);

    // Revoking canDocumentClinicalVisit on Assistant A immediately blocks POST (403) while Assistant B still succeeds (200)
    grants[71].canDocumentClinicalVisit = false;
    expect((await asSession(asstA, postReq)).status).toBe(403);
    expect((await asSession(asstB, postReq)).status).toBe(200);
  });

  it("5. Cashier A vs Cashier B: revoking canViewInvoices strips invoices while keeping balances, and revoking viewPatientLedger returns 403 while Cashier B stays unaffected", async () => {
    const cashA: SessionStub = {
      userId: 81,
      username: "syn_cash_a",
      role: "cashier",
      financeAccess: { viewPatientLedger: true },
      expiresAt: Date.now() + 60_000,
    };
    const cashB: SessionStub = {
      userId: 82,
      username: "syn_cash_b",
      role: "cashier",
      financeAccess: { viewPatientLedger: true },
      expiresAt: Date.now() + 60_000,
    };

    const invoiceGrant: Record<number, boolean> = { 81: false, 82: true };
    mocks.hasLiveStaffRolePermission.mockImplementation(async (s: SessionStub, key: string) =>
      key === "canViewInvoices" ? invoiceGrant[s.userId] === true : true,
    );
    mocks.patientLedger.mockResolvedValue({
      invoices: [{ id: 11, invoiceNumber: "INV-1", totalMinor: 500, discountMinor: 0, status: "open", baseCurrency: "YER" }],
      payments: [{ id: 21, amountMinor: 200, currency: "YER", exchangeRate: 1, baseAmountMinor: 200, kind: "payment", invoiceId: 11, planId: null, openingCurrency: null, settlementAllocation: null }],
      openings: [],
    });
    mocks.listPatientPlans.mockResolvedValue([]);
    mocks.getSettings.mockResolvedValue({});

    // Step 1: Cashier A has canViewInvoices=false -> invoices stripped on ledger & statement while balance stays visible; Cashier B sees full invoices
    const ledgerA = await (await asSession(cashA, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).json();
    const ledgerB = await (await asSession(cashB, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).json();
    expect(ledgerA.invoices).toEqual([]);
    expect(ledgerA.invoicesRedacted).toBe(true);
    expect(ledgerA.balances.YER.dueMinor).toBe(300);
    expect(ledgerB.invoices).toHaveLength(1);
    expect(ledgerB.invoices[0].invoiceNumber).toBe("INV-1");
    expect(ledgerB.invoicesRedacted).toBeUndefined();

    const stmtA = await (await asSession(cashA, () => getStatement(new Request("http://t.invalid/api/patients/1/statement?type=full"), { params: Promise.resolve({ id: "1" }) }))).json();
    const stmtB = await (await asSession(cashB, () => getStatement(new Request("http://t.invalid/api/patients/1/statement?type=full"), { params: Promise.resolve({ id: "1" }) }))).json();
    expect(stmtA.invoicesRedacted).toBe(true);
    expect((stmtA.sections as { title: string }[]).some((s) => s.title.startsWith("فاتورة "))).toBe(false);
    expect(stmtB.invoicesRedacted).toBeUndefined();
    expect((stmtB.sections as { title: string }[]).some((s) => s.title.startsWith("فاتورة "))).toBe(true);

    // Step 2: Revoke viewPatientLedger on Cashier A -> immediate 403 on ledger & statement while Cashier B still gets 200
    cashA.financeAccess = { viewPatientLedger: false };
    expect((await asSession(cashA, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(403);
    expect((await asSession(cashA, () => getStatement(new Request("http://t.invalid/api/patients/1/statement"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(403);
    expect((await asSession(cashB, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(200);
    expect((await asSession(cashB, () => getStatement(new Request("http://t.invalid/api/patients/1/statement"), { params: Promise.resolve({ id: "1" }) }))).status).toBe(200);
  });

  it("6. Accountant A vs Accountant B: revoking canViewInvoices strips invoices on ledger/statement and revoking canViewClinicFinance blocks clinic finance reads while Accountant B stays unaffected", async () => {
    const accA: SessionStub = {
      userId: 91,
      username: "syn_acc_a",
      role: "accountant",
      financeAccess: { viewPatientLedger: true },
      expiresAt: Date.now() + 60_000,
    };
    const accB: SessionStub = {
      userId: 92,
      username: "syn_acc_b",
      role: "accountant",
      financeAccess: { viewPatientLedger: true },
      expiresAt: Date.now() + 60_000,
    };

    const grants: Record<number, Record<string, boolean>> = {
      91: { canViewInvoices: false, canViewClinicFinance: true },
      92: { canViewInvoices: true, canViewClinicFinance: true },
    };

    mocks.hasLiveStaffRolePermission.mockImplementation(async (s: SessionStub, key: string) => grants[s.userId]?.[key] === true);
    mocks.patientLedger.mockResolvedValue({
      invoices: [{ id: 12, invoiceNumber: "INV-2", totalMinor: 1000, discountMinor: 0, status: "open", baseCurrency: "YER" }],
      payments: [],
      openings: [],
    });
    mocks.listPatientPlans.mockResolvedValue([]);
    mocks.getSettings.mockResolvedValue({});
    mocks.listPaymentsByDate.mockResolvedValue([{ id: 301, amountMinor: 1000, currency: "YER" }]);

    // Step 1: canViewInvoices revoked on Accountant A -> ledger & statement redact invoices, Accountant B retains full invoices
    const ledgerA = await (await asSession(accA, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).json();
    const ledgerB = await (await asSession(accB, () => getLedger(new Request("http://t.invalid/api/patients/1/ledger"), { params: Promise.resolve({ id: "1" }) }))).json();
    expect(ledgerA.invoices).toEqual([]);
    expect(ledgerA.invoicesRedacted).toBe(true);
    expect(ledgerB.invoices).toHaveLength(1);
    expect(ledgerB.invoices[0].invoiceNumber).toBe("INV-2");

    const stmtA = await (await asSession(accA, () => getStatement(new Request("http://t.invalid/api/patients/1/statement?type=full"), { params: Promise.resolve({ id: "1" }) }))).json();
    const stmtB = await (await asSession(accB, () => getStatement(new Request("http://t.invalid/api/patients/1/statement?type=full"), { params: Promise.resolve({ id: "1" }) }))).json();
    expect(stmtA.invoicesRedacted).toBe(true);
    expect((stmtA.sections as { title: string }[]).some((s) => s.title.startsWith("فاتورة "))).toBe(false);
    expect(stmtB.invoicesRedacted).toBeUndefined();
    expect((stmtB.sections as { title: string }[]).some((s) => s.title.startsWith("فاتورة "))).toBe(true);

    // Step 2: Revoke canViewClinicFinance on Accountant A -> GET /api/payments returns 403 for A while B still gets 200
    grants[91].canViewClinicFinance = false;
    mocks.listPaymentsByDate.mockClear();
    expect((await asSession(accA, () => getPayments(new Request("http://t.invalid/api/payments")))).status).toBe(403);
    expect(mocks.listPaymentsByDate).not.toHaveBeenCalled();

    const payB = await asSession(accB, () => getPayments(new Request("http://t.invalid/api/payments")));
    expect(payB.status).toBe(200);
    expect((await payB.json()).payments).toHaveLength(1);
  });
});
