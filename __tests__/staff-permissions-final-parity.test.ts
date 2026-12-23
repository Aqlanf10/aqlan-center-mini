import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  session: vi.fn(),
  user: vi.fn(),
  owner: vi.fn(),
  canAccessPatient: vi.fn(),
  issueRadiologyRequest: vi.fn(),
  createParty: vi.fn(),
  getParty: vi.fn(),
  updateParty: vi.fn(),
  createLabService: vi.fn(),
  updateLabService: vi.fn(),
  deleteLabService: vi.fn(),
  getLabService: vi.fn(),
  recordAudit: vi.fn(),
  readInvoiceRevision: vi.fn(),
  reviseInvoice: vi.fn(),
  readSupplierFinanceView: vi.fn(),
  readInventoryReferenceSetup: vi.fn(),
  executeInventoryReferenceSetup: vi.fn(),
  approvePurchaseRequest: vi.fn(),
  listSavedReports: vi.fn(),
  createSavedReport: vi.fn(),
  getVisibleSavedReport: vi.fn(),
  updateSavedReport: vi.fn(),
  deleteSavedReport: vi.fn(),
  listContracts: vi.fn(),
  createContract: vi.fn(),
  getContractById: vi.fn(),
  listContractAddenda: vi.fn(),
  updateContract: vi.fn(),
  decideLeaveRequest: vi.fn(),
  findDisbursementByRequestId: vi.fn(),
  disbursePayrollItem: vi.fn(),
  ensureSchema: vi.fn(),
  poolQuery: vi.fn(),
  inventoryEnabled: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/owner-proof-runtime", () => ({ evaluateOwnerAuthorityForSession: m.owner }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: m.canAccessPatient }));
vi.mock("@/lib/radiology-requests", () => ({
  radiologyDraft: () => ({ centerName: "مركز الأشعة", examType: "OPG", clinicalNote: null }),
  issueRadiologyRequest: m.issueRadiologyRequest,
  listRadiologyRequests: vi.fn(async () => []),
}));
vi.mock("@/lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden",
  findUserByUsername: m.user,
  createParty: m.createParty,
  getParty: m.getParty,
  updateParty: m.updateParty,
  createLabService: m.createLabService,
  updateLabService: m.updateLabService,
  deleteLabService: m.deleteLabService,
  getLabService: m.getLabService,
  listLabServices: vi.fn(async () => []),
  seedLabServicesCatalog: vi.fn(async () => ({ count: 1 })),
  recordAudit: m.recordAudit,
  ensureSchema: m.ensureSchema,
  getPool: () => ({ query: m.poolQuery }),
  journalEntries: vi.fn(async () => []),
}));
vi.mock("@/lib/invoice-revision-db", () => ({
  readInvoiceRevision: m.readInvoiceRevision,
  reviseInvoice: m.reviseInvoice,
}));
vi.mock("@/lib/inventory-domain/rollout", () => ({
  inventoryIntegrationEnabled: m.inventoryEnabled,
  INVENTORY_DISABLED_MESSAGE: "المخزون غير مفعل",
}));
vi.mock("@/lib/inventory-domain/supplier-finance", () => ({
  SUPPLIER_FINANCE_READ_ROLES: new Set(["admin", "accountant"]),
  SUPPLIER_FINANCE_WRITE_ROLES: new Set(["admin"]),
  readSupplierFinanceView: m.readSupplierFinanceView,
  postSupplierInvoice: vi.fn(async () => ({ ok: true })),
  reviseSupplierInvoice: vi.fn(async () => ({ ok: true })),
  cancelSupplierInvoice: vi.fn(async () => ({ ok: true })),
  returnSupplierInvoiceLine: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/inventory-domain/reference-setup-store", () => ({
  readInventoryReferenceSetup: m.readInventoryReferenceSetup,
  readInventoryFirstUseReadiness: vi.fn(async () => ({ ready: true })),
  executeInventoryReferenceSetup: m.executeInventoryReferenceSetup,
}));
vi.mock("@/lib/inventory-domain/procurement-store", () => ({
  approvePurchaseRequest: m.approvePurchaseRequest,
  submitPurchaseRequest: vi.fn(async () => ({ ok: true })),
  revisePurchaseRequest: vi.fn(async () => ({ ok: true })),
  issuePurchaseOrder: vi.fn(async () => ({ ok: true })),
  amendPurchaseOrder: vi.fn(async () => ({ ok: true })),
  postInspectedReceipt: vi.fn(async () => ({ ok: true })),
  resolveQuarantineReceipt: vi.fn(async () => ({ ok: true })),
  recordSupplierInvoiceMatch: vi.fn(async () => ({ ok: true })),
  readProcurementRequests: vi.fn(async () => ({ items: [] })),
  readProcurementCatalog: vi.fn(async () => ({ items: [] })),
  readProcurementWorkbench: vi.fn(async () => ({ requests: [], orders: [] })),
}));
vi.mock("@/lib/saved-reports", () => ({
  SavedReportInputError: class extends Error {},
  listSavedReports: m.listSavedReports,
  createSavedReport: m.createSavedReport,
  getVisibleSavedReport: m.getVisibleSavedReport,
  updateSavedReport: m.updateSavedReport,
  deleteSavedReport: m.deleteSavedReport,
  availableCopyName: vi.fn(async () => "نسخة"),
  normalizeReportSection: () => "overview",
  normalizeSavedReportName: (v: unknown) => String(v ?? "تقرير"),
  normalizeSavedReportQuery: () => ({ reportId: "daily", queryString: "" }),
}));
vi.mock("@/lib/hr-contracts-attendance", () => ({
  HrContractMutationError: class extends Error { status = 400; },
  HrWorkforceMutationError: class extends Error { status = 400; },
  listContracts: m.listContracts,
  createContract: m.createContract,
  getContractById: m.getContractById,
  listContractAddenda: m.listContractAddenda,
  updateContract: m.updateContract,
  transitionContractStatus: vi.fn(async () => ({ ok: true })),
  createContractAddendum: vi.fn(async () => ({ ok: true })),
  decideLeaveRequest: m.decideLeaveRequest,
  listLeaveRequests: vi.fn(async () => []),
}));
vi.mock("@/lib/hr-payroll", () => ({
  HrPayrollError: class extends Error { status = 400; code = "err"; },
  findDisbursementByRequestId: m.findDisbursementByRequestId,
  disbursePayrollItem: m.disbursePayrollItem,
  disburseEntireRun: vi.fn(async () => []),
  reversePayrollDisbursement: vi.fn(async () => ({ ok: true })),
}));

import { GET as exportGet } from "../app/api/export/route";
import { POST as radiologyPost } from "../app/api/patients/[id]/radiology/route";
import { POST as partiesPost } from "../app/api/parties/route";
import { PATCH as partyPatch } from "../app/api/parties/[id]/route";
import { POST as labServicesPost } from "../app/api/lab/services/route";
import { PATCH as labServicePatch, DELETE as labServiceDelete } from "../app/api/lab/services/[id]/route";
import { GET as invoiceCorrectGet, POST as invoiceCorrectPost } from "../app/api/invoices/[id]/correct/route";
import { GET as supplierFinanceGet, POST as supplierFinancePost } from "../app/api/inventory/suppliers/finance/route";
import { GET as procurementSetupGet, POST as procurementSetupPost } from "../app/api/inventory/procurement/setup/route";
import { POST as procurementPost } from "../app/api/inventory/procurement/route";
import { GET as savedReportsGet, POST as savedReportsPost, PATCH as savedReportsPatch, DELETE as savedReportsDelete } from "../app/api/reports/saved/route";
import { GET as hrContractsGet, POST as hrContractsPost } from "../app/api/hr/contracts/route";
import { PATCH as hrContractPatch } from "../app/api/hr/contracts/[id]/route";
import { PATCH as hrLeavePatch } from "../app/api/hr/leaves/[id]/route";
import { GET as hrDisburseGet, POST as hrDisbursePost } from "../app/api/hr/payroll/disburse/route";

type AccountSpec = { userId: number; username: string; role: string; partyId?: number | null; grants: Record<string, boolean> };
let accounts = new Map<string, AccountSpec>();

function registerAccount(spec: AccountSpec) {
  accounts.set(spec.username, spec);
}

function actAs(username: string, isVerifiedOwner = false) {
  const spec = accounts.get(username)!;
  m.session.mockResolvedValue({
    userId: spec.userId,
    username: spec.username,
    role: spec.role,
    partyId: spec.partyId ?? null,
    financeAccess: {},
  });
  m.owner.mockResolvedValue(
    isVerifiedOwner
      ? { isVerifiedOwner: true, boundOwnerUserId: spec.userId }
      : { isVerifiedOwner: false, boundOwnerUserId: null },
  );
}

const jsonReq = (url: string, method: string, body: unknown) =>
  new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const idCtx = { params: Promise.resolve({ id: "1" }) };

beforeEach(() => {
  vi.resetAllMocks();
  accounts = new Map();
  m.user.mockImplementation(async (username: string) => {
    const spec = accounts.get(username);
    if (!spec) return null;
    return {
      id: spec.userId,
      username: spec.username,
      role: spec.role,
      isActive: true,
      partyId: spec.partyId ?? null,
      [Symbol.for("aqlan.rawUserPermissions")]: spec.grants,
    };
  });
  m.canAccessPatient.mockResolvedValue(true);
  m.inventoryEnabled.mockReturnValue(true);
  m.poolQuery.mockResolvedValue({ rows: [] });
  m.issueRadiologyRequest.mockResolvedValue({ id: 1, createdAt: new Date().toISOString() });
  m.createParty.mockResolvedValue({ id: 10, name: "مختبر النور", kind: "lab", commissionPercent: 0, isActive: true });
  m.getParty.mockResolvedValue({ id: 10, name: "مختبر النور", kind: "lab", commissionPercent: 0, isActive: true });
  m.updateParty.mockResolvedValue({ id: 10, name: "مختبر النور 2", kind: "lab", commissionPercent: 0, isActive: true });
  m.createLabService.mockResolvedValue({ id: 5, name: "تاج زيركون", isActive: true });
  m.getLabService.mockResolvedValue({ id: 5, name: "تاج زيركون", isActive: true });
  m.updateLabService.mockResolvedValue({ id: 5, name: "تاج معدل", isActive: true, category: "prostho", toothScope: "single_tooth" });
  m.deleteLabService.mockResolvedValue({ deactivated: true });
  m.readInvoiceRevision.mockResolvedValue({ invoice: { id: 1 } });
  m.reviseInvoice.mockResolvedValue({ replayed: false, invoice: { id: 1 } });
  m.readSupplierFinanceView.mockResolvedValue({ orders: [] });
  m.readInventoryReferenceSetup.mockResolvedValue({ items: [] });
  m.executeInventoryReferenceSetup.mockResolvedValue({ ok: true });
  m.approvePurchaseRequest.mockResolvedValue({ ok: true });
  m.listSavedReports.mockResolvedValue([]);
  m.createSavedReport.mockResolvedValue({ id: 9, name: "مشترك", isShared: true });
  m.getVisibleSavedReport.mockResolvedValue({ id: 9, name: "مشترك", isShared: true, reportId: "daily", sectionId: "overview", queryString: "" });
  m.updateSavedReport.mockResolvedValue({ id: 9, name: "معدّل", isShared: true });
  m.deleteSavedReport.mockResolvedValue(true);
  m.listContracts.mockResolvedValue([]);
  m.createContract.mockResolvedValue({ id: 1 });
  m.updateContract.mockResolvedValue({ id: 1 });
  m.decideLeaveRequest.mockResolvedValue({ id: 1, status: "approved" });
  m.findDisbursementByRequestId.mockResolvedValue(null);
  m.disbursePayrollItem.mockResolvedValue({ id: 1, replayed: false });
});

describe("Final parity: 12 newly separated server-enforced permission controls & per-account isolation", () => {
  it("separates canExportAppointments and canExportVisits from canExportData without affecting sibling admin accounts", async () => {
    registerAccount({ userId: 10, username: "admin_a", role: "admin", grants: { canExportAppointments: false, canExportVisits: true } });
    registerAccount({ userId: 11, username: "admin_b", role: "admin", grants: {} });

    actAs("admin_a");
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=appointments"))).status).toBe(403);
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=visits"))).status).toBe(200);
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=patients"))).status).toBe(200);

    // Sibling admin_b of the exact same role keeps inherited appointments export!
    actAs("admin_b");
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=appointments"))).status).toBe(200);

    // Revoking canExportVisits blocks visits only
    registerAccount({ userId: 12, username: "admin_c", role: "admin", grants: { canExportVisits: false } });
    actAs("admin_c");
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=visits"))).status).toBe(403);
    expect((await exportGet(new Request("https://synthetic.invalid/api/export?table=appointments"))).status).toBe(200);
  });

  it("enforces canManageRadiologyRequests per doctor account without affecting sibling doctors", async () => {
    registerAccount({ userId: 20, username: "doc_a", role: "doctor", partyId: 101, grants: { canManageRadiologyRequests: false } });
    registerAccount({ userId: 21, username: "doc_b", role: "doctor", partyId: 102, grants: {} });

    actAs("doc_a");
    expect((await radiologyPost(jsonReq("https://synthetic.invalid/api/patients/1/radiology", "POST", { centerName: "مركز", examType: "OPG" }), idCtx)).status).toBe(403);

    actAs("doc_b");
    expect((await radiologyPost(jsonReq("https://synthetic.invalid/api/patients/1/radiology", "POST", { centerName: "مركز", examType: "OPG" }), idCtx)).status).toBe(201);
  });

  it("enforces canManageLabDirectory (lab parties only) and canManageLabServices independently", async () => {
    registerAccount({ userId: 30, username: "admin_lab_dir_revoked", role: "admin", grants: { canManageLabDirectory: false } });
    registerAccount({ userId: 31, username: "admin_lab_srv_revoked", role: "admin", grants: { canManageLabServices: false } });

    actAs("admin_lab_dir_revoked");
    expect((await partiesPost(jsonReq("https://synthetic.invalid/api/parties", "POST", { name: "معمل", kind: "lab" }))).status).toBe(403);
    expect((await partyPatch(jsonReq("https://synthetic.invalid/api/parties/10", "PATCH", { name: "معمل 2" }), { params: Promise.resolve({ id: "10" }) })).status).toBe(403);
    // Lab services still allowed for this admin
    expect((await labServicesPost(jsonReq("https://synthetic.invalid/api/lab/services", "POST", { name: "تاج" }))).status).toBe(201);

    actAs("admin_lab_srv_revoked");
    expect((await labServicesPost(jsonReq("https://synthetic.invalid/api/lab/services", "POST", { name: "تاج" }))).status).toBe(403);
    expect((await labServicePatch(jsonReq("https://synthetic.invalid/api/lab/services/5", "PATCH", { name: "تاج 2" }), { params: Promise.resolve({ id: "5" }) })).status).toBe(403);
    expect((await labServiceDelete(new Request("https://synthetic.invalid/api/lab/services/5", { method: "DELETE" }), { params: Promise.resolve({ id: "5" }) })).status).toBe(403);
    // Lab directory still allowed for this admin
    expect((await partiesPost(jsonReq("https://synthetic.invalid/api/parties", "POST", { name: "معمل", kind: "lab" }))).status).toBe(201);
  });

  it("enforces canCorrectInvoices and canManageSupplierFinance on server with owner bypass", async () => {
    registerAccount({ userId: 40, username: "admin_fin_revoked", role: "admin", grants: { canCorrectInvoices: false, canManageSupplierFinance: false } });

    actAs("admin_fin_revoked");
    expect((await invoiceCorrectGet(new Request("https://synthetic.invalid/api/invoices/1/correct"), idCtx)).status).toBe(403);
    expect((await invoiceCorrectPost(jsonReq("https://synthetic.invalid/api/invoices/1/correct", "POST", { reason: "test" }), idCtx)).status).toBe(403);
    expect((await supplierFinanceGet(new Request("https://synthetic.invalid/api/inventory/suppliers/finance?orderId=o1"))).status).toBe(403);
    expect((await supplierFinancePost(jsonReq("https://synthetic.invalid/api/inventory/suppliers/finance", "POST", { command: "invoice.post", operationKey: "k1", invoice: {} }))).status).toBe(403);

    // Verified owner is never locked out even if raw column has false
    actAs("admin_fin_revoked", true);
    expect((await invoiceCorrectGet(new Request("https://synthetic.invalid/api/invoices/1/correct"), idCtx)).status).toBe(200);
    expect((await supplierFinanceGet(new Request("https://synthetic.invalid/api/inventory/suppliers/finance?orderId=o1"))).status).toBe(200);
  });

  it("enforces canApproveProcurement on setup and approval commands while keeping movement checks distinct", async () => {
    registerAccount({ userId: 50, username: "admin_no_approve", role: "admin", grants: { canApproveProcurement: false } });
    registerAccount({ userId: 51, username: "admin_can_approve", role: "admin", grants: {} });

    actAs("admin_no_approve");
    expect((await procurementSetupGet(new Request("https://synthetic.invalid/api/inventory/procurement/setup"))).status).toBe(403);
    expect((await procurementSetupPost(jsonReq("https://synthetic.invalid/api/inventory/procurement/setup", "POST", { command: "item.upsert" }))).status).toBe(403);
    expect((await procurementPost(jsonReq("https://synthetic.invalid/api/inventory/procurement", "POST", {
      command: "request.approve",
      operationKey: "op-1",
      approval: { requestId: "req-1", version: 1, decisions: [] },
    }))).status).toBe(403);

    actAs("admin_can_approve");
    expect((await procurementSetupGet(new Request("https://synthetic.invalid/api/inventory/procurement/setup"))).status).toBe(200);
    expect((await procurementPost(jsonReq("https://synthetic.invalid/api/inventory/procurement", "POST", {
      command: "request.approve",
      operationKey: "op-2",
      approval: { requestId: "req-1", version: 1, decisions: [] },
    }))).status).toBe(200);
  });

  it("enforces canManageSharedReportTemplates for shared templates without blocking private saved reports", async () => {
    registerAccount({ userId: 60, username: "admin_no_share", role: "admin", grants: { canManageSharedReportTemplates: false } });

    actAs("admin_no_share");
    const getRes = await savedReportsGet();
    expect(getRes.status).toBe(200);
    expect((await getRes.json()).canShare).toBe(false);

    expect((await savedReportsPost(jsonReq("https://synthetic.invalid/api/reports/saved", "POST", { name: "قالب عام", reportId: "daily", isShared: true }))).status).toBe(403);
    expect((await savedReportsPost(jsonReq("https://synthetic.invalid/api/reports/saved", "POST", { name: "تقرير خاص", reportId: "daily", isShared: false }))).status).toBe(201);
    expect((await savedReportsPatch(jsonReq("https://synthetic.invalid/api/reports/saved", "PATCH", { id: 9, name: "تعديل مشترك" }))).status).toBe(403);
    expect((await savedReportsDelete(new Request("https://synthetic.invalid/api/reports/saved?id=9", { method: "DELETE" }))).status).toBe(403);
  });

  it("enforces canManageHrContracts, canApproveHrLeaves, and canDisburseHrPayroll independently", async () => {
    registerAccount({ userId: 70, username: "admin_hr_revoked", role: "admin", grants: { canManageHrContracts: false, canApproveHrLeaves: false, canDisburseHrPayroll: false } });
    registerAccount({ userId: 71, username: "admin_hr_ok", role: "admin", grants: {} });

    actAs("admin_hr_revoked");
    expect((await hrContractsGet(new Request("https://synthetic.invalid/api/hr/contracts"))).status).toBe(403);
    expect((await hrContractsPost(jsonReq("https://synthetic.invalid/api/hr/contracts", "POST", { staffId: 1, title: "عقد", startDate: "2026-01-01" }))).status).toBe(403);
    expect((await hrContractPatch(jsonReq("https://synthetic.invalid/api/hr/contracts/1", "PATCH", { title: "تعديل" }), idCtx)).status).toBe(403);
    expect((await hrLeavePatch(jsonReq("https://synthetic.invalid/api/hr/leaves/1", "PATCH", { status: "approved" }), idCtx)).status).toBe(403);
    expect((await hrDisburseGet(new Request("https://synthetic.invalid/api/hr/payroll/disburse?clientRequestId=req-12345678"))).status).toBe(403);
    expect((await hrDisbursePost(jsonReq("https://synthetic.invalid/api/hr/payroll/disburse", "POST", { itemId: 1, clientRequestId: "req-12345678" }))).status).toBe(403);

    actAs("admin_hr_ok");
    expect((await hrContractsGet(new Request("https://synthetic.invalid/api/hr/contracts"))).status).toBe(200);
    expect((await hrLeavePatch(jsonReq("https://synthetic.invalid/api/hr/leaves/1", "PATCH", { status: "approved" }), idCtx)).status).toBe(200);
    expect((await hrDisburseGet(new Request("https://synthetic.invalid/api/hr/payroll/disburse?clientRequestId=req-12345678"))).status).toBe(200);
  });
});
