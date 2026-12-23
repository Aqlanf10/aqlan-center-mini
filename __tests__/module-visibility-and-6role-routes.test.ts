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
  patientWorkflow: vi.fn(),
  getSettings: vi.fn(),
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
  getSettings: mocks.getSettings,
  getClinicalVisit: mocks.getClinicalVisit,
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
import { GET as getInvoiceRoute } from "../app/api/invoices/[id]/route";
import { GET as getPayments, POST as postPayments } from "../app/api/payments/route";
import { POST as postPlanItem } from "../app/api/plans/[id]/items/route";
import { PATCH as patchPlanStatus } from "../app/api/plans/[id]/route";
import { POST as postSavedReport } from "../app/api/reports/saved/route";
import { GET as getHrStaff } from "../app/api/hr/staff/[id]/route";
import { PATCH as patchHrSchedule, GET as getHrSchedule } from "../app/api/hr/schedules/[id]/route";
import { GET as getPayrollPeriods } from "../app/api/hr/payroll/periods/route";
import { POST as postServicePrices } from "../app/api/services/prices/route";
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

  it("witness #2 fixed: reception with view patients only cannot change phone or clinical note, and clinical note stays blocked even with canAddPatient", async () => {
    mocks.requireSession.mockResolvedValue({userId:5, username:"syn_rec_a", role:"reception", expiresAt:Date.now()+60000});
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients");
    const patient={id:10,fullName:"Synthetic Patient",phone:"700000000",patientNumber:"SYN-10",medicalAlert:null,note:"original",gender:"male"};
    mocks.getPatientFile.mockResolvedValue({patient});
    mocks.updatePatient.mockResolvedValue({...patient,phone:"711111111",note:"altered"});
    const res=await patchPatient(new Request("http://t.invalid/api/patients/10",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({phone:"711111111",note:"altered"})}),{params:Promise.resolve({id:"10"})});
    expect(res.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    // Phone-only change still denied without canAddPatient
    const phoneOnly=await patchPatient(new Request("http://t.invalid/api/patients/10",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({phone:"711111111"})}),{params:Promise.resolve({id:"10"})});
    expect(phoneOnly.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();

    // Even with canAddPatient granted, clinical note remains strictly forbidden for reception
    mocks.hasLiveReceptionPermission.mockImplementation(async (_s:unknown,key:string)=>key==="canViewPatients"||key==="canAddPatient");
    const noteRes=await patchPatient(new Request("http://t.invalid/api/patients/10",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({note:"altered"})}),{params:Promise.resolve({id:"10"})});
    expect(noteRes.status).toBe(403);
    expect(mocks.updatePatient).not.toHaveBeenCalled();
  });
});

import { GET as witnessClinical } from "../app/api/visits/[id]/clinical/route";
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
    mocks.hasLiveStaffRolePermission.mockImplementation(async(_s:unknown,key:string)=>key==="canViewClinicalRecord");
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
