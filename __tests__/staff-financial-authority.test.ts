import { describe, expect, it, vi } from "vitest";
import { parseDoctorPermissions } from "../lib/doctor-permissions";
import { financeStaffActions } from "../lib/staff-access-finance";
import { canReadStaffReceipt } from "../lib/staff-receipt-access";
import { canIssueStaffInvoice, standaloneStaffInvoice } from "../lib/staff-invoice-access";
import { canCollectStaffPayment } from "../lib/staff-collection-access";
import { GET as financeReport } from "../app/api/finance/report/route";
import { POST as collectPlan } from "../app/api/plans/[id]/route";
import { POST as collectSchedule } from "../app/api/patients/[id]/debt-repayments/[arrangementId]/collect/route";
import { GET as priceList } from "../app/api/lab/pricing/route";
import { financeSummaryFixture } from "./fixtures/finance-summary";

const mock = vi.hoisted(() => ({ current: vi.fn(), patient: vi.fn(), summary: vi.fn(), audit: vi.fn(), prices: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: mock.current }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: mock.patient }));
vi.mock("@/lib/db", () => ({ CLINIC_TIME_ZONE: "Asia/Aden", financeSummary: mock.summary, insertAuditRow: mock.audit,
  getPool: () => ({}), listLabPricingRules: mock.prices, findUserByUsername: vi.fn() }));
const employee = (role: string, overrides: Record<string, boolean> = {}, username = "desk-a") =>
  ({ userId: 1, role, username, expiresAt: Date.now() + 30000, staffAccessOverrides: overrides });

describe("individual financial operations", () => {
  it("retains reception defaults, applies an individual deny, and keeps invoice creation independent of collection/receipt/report grants", async () => {
    const legacy = financeStaffActions.filter(action => action.legacy("reception", parseDoctorPermissions(null, "reception"))).map(a=>a.key);
    expect(legacy.sort()).toEqual(["finance.invoices.create", "finance.patient-ledger.view"]);
    mock.patient.mockResolvedValue(true);
    expect(await canIssueStaffInvoice(employee("reception", {"finance.invoices.create": false}), 9)).toBe(false);
    expect(await canIssueStaffInvoice(employee("reception", {}, "desk-b"), 9)).toBe(true);
    const actor = employee("assistant", {"finance.invoices.create": true});
    expect(await canIssueStaffInvoice(actor, 9)).toBe(true);
    expect(await canCollectStaffPayment(actor, 9)).toBe(false);
    expect(await canReadStaffReceipt(actor, {createdBy: actor.username, patientId: 9})).toBe(false);
    mock.patient.mockResolvedValue(false);
    expect(await canIssueStaffInvoice(actor, 10)).toBe(false);
    const simple = {patientId:9, currency:"YER", items:[{description:"بند", price:"25", priceReason:"سعر متفق"}]};
    expect(standaloneStaffInvoice(simple)).toBe(true);
    expect(standaloneStaffInvoice({...simple, repaymentTerms:{}})).toBe(false);
    expect(standaloneStaffInvoice({...simple, items:[{...simple.items[0], serviceId: 9}]})).toBe(false);
  });
  it("binds own and other staff receipt decisions to the issuer and the actual patient", async () => {
    mock.patient.mockResolvedValue(true);
    const own = employee("reception", {"finance.receipts.print-own": true});
    const other = employee("reception", {"finance.receipts.print-others": true});
    const receipt = {createdBy:"desk-a", patientId: 9};
    expect(await canReadStaffReceipt(own, receipt)).toBe(true);
    expect(await canReadStaffReceipt(other, receipt)).toBe(false);
    expect(await canReadStaffReceipt(own, {...receipt, createdBy:"desk-b"})).toBe(false);
    expect(await canReadStaffReceipt(other, {...receipt, createdBy:"desk-b"})).toBe(true);
    mock.patient.mockResolvedValue(false);
    expect(await canReadStaffReceipt(other, {...receipt, createdBy:"desk-b"})).toBe(false);
  });
  it("projects granted clinic revenue without expenses/profit and requires a separate download grant", async () => {
    const actor = employee("reception", {"finance.clinic-revenue-summary.view": true});
    mock.current.mockResolvedValue(actor); mock.summary.mockResolvedValue(financeSummaryFixture);
    const response = await financeReport(new Request("https://test.invalid/api/finance/report"));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.income.byCurrency).toEqual(financeSummaryFixture.income.byCurrency);
    expect(result).not.toHaveProperty("expenses"); expect(result).not.toHaveProperty("netMinor");
    const csv = () => financeReport(new Request("https://test.invalid/api/finance/report?format=csv"));
    expect((await csv()).status).toBe(403);
    actor.staffAccessOverrides["finance.clinic-revenue-summary.export"] = true;
    const exported = await csv();
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain("USD,56");
    expect(mock.audit).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({actor: "desk-a", action: "export.download"}));
    actor.staffAccessOverrides["finance.clinic-revenue-summary.view"] = false;
    expect((await csv()).status).toBe(403);
  });
  it("an explicit collection denial also covers the plan and scheduled repayment entry points before parsing financial data", async () => {
    mock.current.mockResolvedValue(employee("admin", {"finance.payments.collect": false}));
    const request = () => new Request("https://test.invalid", {method:"POST", body:"{}"});
    expect((await collectPlan(request(), {params:Promise.resolve({id:"10"})})).status).toBe(403);
    expect((await collectSchedule(request(), {params:Promise.resolve({id:"10", arrangementId:"11"})})).status).toBe(403);
  });
  it("grants the price list without disclosing authors, notes or enabling the resolver", async () => {
    mock.current.mockResolvedValue(employee("reception", {"finance.lab-price-list.view": true}));
    mock.prices.mockResolvedValue([{partyName:"مختبر",serviceName:"خدمة",costMinor:2500,costCurrency:"SAR",effectiveFrom:"2026-01-01",
      effectiveTo:null,note:"private",createdBy:"someone",partyId:8}]);
    const response = await priceList(new Request("https://test.invalid/api/lab/pricing"));
    expect(await response.json()).toEqual({rules:[{partyName:"مختبر",serviceName:"خدمة",costMinor:2500,costCurrency:"SAR",effectiveFrom:"2026-01-01",effectiveTo:null}]});
    expect((await priceList(new Request("https://test.invalid/api/lab/pricing?resolve=1&partyId=8&labServiceId=7"))).status).toBe(403);
  });
});
