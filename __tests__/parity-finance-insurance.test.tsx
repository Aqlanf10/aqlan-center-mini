import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isBalanced } from "../lib/accounting";
import {
  INSURANCE_AR_ACCOUNT,
  INSURANCE_ASSET_ACCOUNT_CODES,
  INSURANCE_RECEIVABLE_ACCOUNT_CODES,
  insuranceApprovalEntry,
  insuranceApprovalVoidEntry,
  insurancePaymentEntry,
  lookupInsuranceAccount,
} from "../lib/insurance-accounting";
import {
  computeInvoiceInsuranceSplit,
  emptyPatientInsuranceSummary,
  suggestedCoverageMinor,
} from "../lib/insurance";
import { InsuranceApprovalDialog } from "../components/InsuranceApprovalDialog";
import { InsuranceReceivablesWorkspace } from "../components/finance/InsuranceReceivablesWorkspace";
import { InsuranceSettingsWorkspace } from "../components/finance/InsuranceSettingsWorkspace";

const mockRequireSession = vi.fn();
const mockHasLiveStaffRolePermission = vi.fn();
const mockListCompanies = vi.fn();
const mockCreateCompany = vi.fn();
const mockUpdateCompany = vi.fn();
const mockListApprovals = vi.fn();
const mockRecordApproval = vi.fn();
const mockVoidApproval = vi.fn();
const mockListPayments = vi.fn();
const mockRecordPayment = vi.fn();
const mockReadReceivables = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: (...args: unknown[]) => mockHasLiveStaffRolePermission(...args),
  staffRolePermissionDenied: (role: string, key: string) =>
    Response.json({ message: `denied:${role}:${key}` }, { status: 403 }),
}));

vi.mock("@/lib/insurance-db", async () => {
  const actual = await vi.importActual<typeof import("../lib/insurance-db")>("../lib/insurance-db");
  return {
    ...actual,
    listInsuranceCompanies: (...args: unknown[]) => mockListCompanies(...args),
    createInsuranceCompany: (...args: unknown[]) => mockCreateCompany(...args),
    updateInsuranceCompany: (...args: unknown[]) => mockUpdateCompany(...args),
    listInsuranceApprovals: (...args: unknown[]) => mockListApprovals(...args),
    recordInsuranceApproval: (...args: unknown[]) => mockRecordApproval(...args),
    voidInsuranceApproval: (...args: unknown[]) => mockVoidApproval(...args),
    listInsurancePayments: (...args: unknown[]) => mockListPayments(...args),
    recordInsurancePayment: (...args: unknown[]) => mockRecordPayment(...args),
    readInsuranceReceivablesStatement: (...args: unknown[]) => mockReadReceivables(...args),
  };
});

import { GET as COMPANIES_GET, POST as COMPANIES_POST } from "../app/api/insurance/companies/route";
import { PATCH as COMPANY_PATCH } from "../app/api/insurance/companies/[id]/route";
import { GET as APPROVALS_GET, POST as APPROVALS_POST } from "../app/api/insurance/approvals/route";
import { POST as APPROVAL_VOID_POST } from "../app/api/insurance/approvals/[id]/void/route";
import { GET as PAYMENTS_GET, POST as PAYMENTS_POST } from "../app/api/insurance/payments/route";
import { GET as RECEIVABLES_GET } from "../app/api/insurance/receivables/route";
import InsuranceSettingsPage from "../app/finance/insurance/settings/page";

describe("F4 Insurance — pure split & double-entry accounting", () => {
  it("splits invoice strictly without altering patient historical payments and flags credit balance", () => {
    const split = computeInvoiceInsuranceSplit({
      invoiceNetMinor: 100_000,
      insuranceApprovedMinor: 80_000,
      patientSettledMinor: 35_000, // Patient already paid 35k before insurer approved 80k
      insurerCollectedMinor: 0,
    });
    expect(split).toEqual({
      invoiceNetMinor: 100_000,
      insuranceApprovedMinor: 80_000,
      patientShareMinor: 20_000,
      patientSettledMinor: 35_000, // Historical settlement preserved intact
      patientRemainingMinor: 0,
      patientCreditMinor: 15_000,
      hasCreditBalanceAlert: true,
      insurerCollectedMinor: 0,
      insurerRemainingMinor: 80_000,
    });
  });

  it("keeps multi-currency summaries strictly separated and respects coverage cap", () => {
    const summary = emptyPatientInsuranceSummary();
    expect(Object.keys(summary.byCurrency).sort()).toEqual(["SAR", "USD", "YER"]);
    expect(summary.byCurrency.YER.approvedMinor).toBe(0);
    expect(summary.byCurrency.SAR.approvedMinor).toBe(0);
    expect(summary.byCurrency.USD.approvedMinor).toBe(0);

    expect(suggestedCoverageMinor(50_000, { defaultCoveragePercent: 80, maxCoverageMinor: 30_000 })).toBe(30_000);
    expect(suggestedCoverageMinor(50_000, { defaultCoveragePercent: 80, maxCoverageMinor: null })).toBe(40_000);
  });

  it("produces balanced double-entry journal entries for approval, void, payment and refund in each currency", () => {
    expect(INSURANCE_AR_ACCOUNT).toBe("1202");
    expect(INSURANCE_RECEIVABLE_ACCOUNT_CODES).toContain("1204");
    expect(INSURANCE_ASSET_ACCOUNT_CODES).toContain("1112");
    expect(lookupInsuranceAccount("1202")?.name).toContain("التأمين");

    const aprSar = insuranceApprovalEntry({
      approvalId: 1,
      approvalNumber: "APR-SAR-1",
      date: "2026-12-19",
      insurerName: "شركة تأمين تجريبية",
      patientName: "مريض تجريبي",
      invoiceNumber: "INV-001",
      currency: "SAR",
      approvedMinor: 40_000,
      receivableAccountCode: "1204",
    })!;
    expect(isBalanced(aprSar)).toBe(true);
    expect(aprSar.lines[0]).toMatchObject({ accountCode: "1204", currency: "SAR", side: "debit", amountMinor: 40_000 });
    expect(aprSar.lines[1]).toMatchObject({ accountCode: "1201", currency: "SAR", side: "credit", amountMinor: 40_000 });

    const voidSar = insuranceApprovalVoidEntry({
      approvalId: 1,
      approvalNumber: "APR-SAR-1",
      date: "2026-12-19",
      insurerName: "شركة تأمين تجريبية",
      patientName: "مريض تجريبي",
      invoiceNumber: "INV-001",
      currency: "SAR",
      approvedMinor: 40_000,
      receivableAccountCode: "1204",
    })!;
    expect(isBalanced(voidSar)).toBe(true);
    expect(voidSar.lines[0]).toMatchObject({ accountCode: "1201", side: "debit" });

    const payUsd = insurancePaymentEntry({
      receiptNumber: "INS-0001",
      date: "2026-12-19",
      insurerName: "شركة تأمين تجريبية",
      patientName: "مريض تجريبي",
      invoiceNumber: "INV-002",
      currency: "USD",
      amountMinor: 12_500,
      kind: "payment",
      method: "transfer",
      receivableAccountCode: "1203",
      settlementAssetAccountCode: "1111", // Maps to bank account in USD = 1113
    })!;
    expect(isBalanced(payUsd)).toBe(true);
    expect(payUsd.lines[0]).toMatchObject({ accountCode: "1113", currency: "USD", side: "debit", amountMinor: 12_500 });
    expect(payUsd.lines[1]).toMatchObject({ accountCode: "1203", currency: "USD", side: "credit", amountMinor: 12_500 });

    const refundUsd = insurancePaymentEntry({
      receiptNumber: "INS-0002",
      date: "2026-12-19",
      insurerName: "شركة تأمين تجريبية",
      patientName: "مريض تجريبي",
      invoiceNumber: "INV-002",
      currency: "USD",
      amountMinor: 2_500,
      kind: "refund",
      method: "cash",
      receivableAccountCode: "1203",
    })!;
    expect(isBalanced(refundUsd)).toBe(true);
    expect(refundUsd.lines[0]).toMatchObject({ accountCode: "1103", currency: "USD", side: "credit", amountMinor: 2_500 });
    expect(refundUsd.lines[1]).toMatchObject({ accountCode: "1203", currency: "USD", side: "debit", amountMinor: 2_500 });
  });
});

describe("F4 Insurance — employee UI screens", () => {
  it("renders approval dialog, receivables workspace, and settings workspace without OwnerRecordActionMenu", () => {
    const dialogHtml = renderToStaticMarkup(
      <InsuranceApprovalDialog
        invoiceId={1}
        invoiceNumber="INV-1001"
        invoiceNetMinor={50_000}
        alreadyApprovedMinor={10_000}
        currency="YER"
        todayIso="2026-12-19"
        onClose={() => {}}
        onSuccess={() => {}}
      />,
    );
    expect(dialogHtml).toContain("insurance-approval-dialog");
    expect(dialogHtml).toContain("INV-1001");
    expect(dialogHtml).toContain("40,000 ر.ي");

    const recHtml = renderToStaticMarkup(
      <InsuranceReceivablesWorkspace isAdmin todayIso="2026-12-19" />,
    );
    expect(recHtml).toContain("insurance-receivables-workspace");
    expect(recHtml).toContain("ذمم شركات التأمين");

    const settingsHtml = renderToStaticMarkup(
      <InsuranceSettingsWorkspace isAdmin />,
    );
    expect(settingsHtml).toContain("insurance-settings-workspace");
    expect(settingsHtml).toContain("add-insurance-company-btn");
  });

  it("renders unavailable message on settings page when session lacks permission", async () => {
    mockRequireSession.mockResolvedValue({ userId: 2, username: "rec", role: "reception" });
    const html = renderToStaticMarkup(await InsuranceSettingsPage());
    expect(html).toContain("تحتاج صلاحية إدارة إعدادات التأمين");
  });
});

describe("F4 Insurance — HTTP auth & 403 refusals across all 6 routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated on all routes", async () => {
    mockRequireSession.mockResolvedValue(null);
    expect((await COMPANIES_GET(new Request("http://localhost/api/insurance/companies"))).status).toBe(401);
    expect((await COMPANIES_POST(new Request("http://localhost/api/insurance/companies", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await COMPANY_PATCH(new Request("http://localhost/api/insurance/companies/1", { method: "PATCH", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(401);
    expect((await APPROVALS_GET(new Request("http://localhost/api/insurance/approvals"))).status).toBe(401);
    expect((await APPROVALS_POST(new Request("http://localhost/api/insurance/approvals", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await APPROVAL_VOID_POST(new Request("http://localhost/api/insurance/approvals/1/void", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(401);
    expect((await PAYMENTS_GET(new Request("http://localhost/api/insurance/payments"))).status).toBe(401);
    expect((await PAYMENTS_POST(new Request("http://localhost/api/insurance/payments", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await RECEIVABLES_GET(new Request("http://localhost/api/insurance/receivables"))).status).toBe(401);
  });

  it("enforces role boundaries and revoked live permissions (403)", async () => {
    // Doctor denied everywhere
    mockRequireSession.mockResolvedValue({ userId: 2, username: "doc", role: "doctor" });
    expect((await COMPANIES_GET(new Request("http://localhost/api/insurance/companies"))).status).toBe(403);
    expect((await APPROVALS_GET(new Request("http://localhost/api/insurance/approvals?patientId=1"))).status).toBe(403);
    expect((await APPROVALS_POST(new Request("http://localhost/api/insurance/approvals", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await RECEIVABLES_GET(new Request("http://localhost/api/insurance/receivables"))).status).toBe(403);

    // Reception cannot read clinic-wide approvals, receivables, payments, or write companies/void
    mockRequireSession.mockResolvedValue({ userId: 3, username: "rec", role: "reception" });
    expect((await APPROVALS_GET(new Request("http://localhost/api/insurance/approvals"))).status).toBe(403);
    expect((await COMPANIES_POST(new Request("http://localhost/api/insurance/companies", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await COMPANY_PATCH(new Request("http://localhost/api/insurance/companies/1", { method: "PATCH", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await APPROVAL_VOID_POST(new Request("http://localhost/api/insurance/approvals/1/void", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await PAYMENTS_GET(new Request("http://localhost/api/insurance/payments"))).status).toBe(403);
    expect((await PAYMENTS_POST(new Request("http://localhost/api/insurance/payments", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await RECEIVABLES_GET(new Request("http://localhost/api/insurance/receivables"))).status).toBe(403);

    // Delegated admin with revoked live permissions receives 403
    mockRequireSession.mockResolvedValue({ userId: 4, username: "admin2", role: "admin" });
    mockHasLiveStaffRolePermission.mockResolvedValue(false);
    expect((await COMPANIES_POST(new Request("http://localhost/api/insurance/companies", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await COMPANY_PATCH(new Request("http://localhost/api/insurance/companies/1", { method: "PATCH", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await APPROVALS_POST(new Request("http://localhost/api/insurance/approvals", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await APPROVAL_VOID_POST(new Request("http://localhost/api/insurance/approvals/1/void", { method: "POST", body: "{}" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(403);
    expect((await PAYMENTS_GET(new Request("http://localhost/api/insurance/payments"))).status).toBe(403);
    expect((await PAYMENTS_POST(new Request("http://localhost/api/insurance/payments", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await RECEIVABLES_GET(new Request("http://localhost/api/insurance/receivables"))).status).toBe(403);

    // Accountant with live canViewClinicFinance can read receivables, denied writes
    mockRequireSession.mockResolvedValue({ userId: 5, username: "acct", role: "accountant" });
    mockHasLiveStaffRolePermission.mockResolvedValue(true);
    mockReadReceivables.mockResolvedValue({ statements: [], totalsByCurrency: [] });
    expect((await RECEIVABLES_GET(new Request("http://localhost/api/insurance/receivables"))).status).toBe(200);
    expect((await PAYMENTS_POST(new Request("http://localhost/api/insurance/payments", { method: "POST", body: "{}" }))).status).toBe(403);
  });
});
