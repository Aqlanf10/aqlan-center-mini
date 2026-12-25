import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  session: vi.fn(),
  record: vi.fn(),
  payment: vi.fn(),
  audit: vi.fn(),
  reception: vi.fn(),
  liveGrant: vi.fn(),
}));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: mock.liveGrant,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/session", () => ({ requireSession: mock.session }));
vi.mock("@/lib/db", () => ({ getPayment: mock.payment, recordPrint: mock.record, recordAudit: mock.audit, getPrescription: vi.fn() }));
vi.mock("@/lib/patient-access", () => ({ canAccessPatient: vi.fn() }));
vi.mock("@/lib/reception-receipt-print", () => ({ recordReceptionReceiptPrint: mock.reception }));
vi.mock("@/lib/reception-collection-scope", () => ({ CollectionScopeDenied: class extends Error {} }));

import { POST } from "../app/api/print-log/route";

const log = (docType: string) => POST(new Request("http://localhost/api/print-log", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ docType, docId: 81 }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mock.liveGrant.mockResolvedValue(true);
  mock.session.mockResolvedValue({ username: "qa-admin", role: "admin" });
  mock.payment.mockResolvedValue({ id: 81 });
});

describe("Mini registered receipt printing", () => {
  it.each([0, 2])("reports the committed receipt count (%s)", async previous => {
    mock.record.mockResolvedValue(previous);
    const result = await log("receipt");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ previous, reprint: previous > 0 });
    expect(mock.audit).toHaveBeenCalledTimes(previous ? 1 : 0);
  });
  it("never claims the first print succeeded if receipt logging fails", async () => {
    mock.record.mockRejectedValue(new Error("synthetic unavailable"));
    const result = await log("receipt");
    expect(result.status).toBe(503);
    expect(await result.json()).not.toHaveProperty("reprint");
  });
  it("keeps reception on the scoped recorder", async () => {
    mock.session.mockResolvedValue({ username: "qa-reception", role: "reception" });
    mock.reception.mockResolvedValue(1);
    const result = await log("receipt");
    expect(await result.json()).toEqual({ previous: 1, reprint: true });
    expect(mock.reception).toHaveBeenCalledWith(81, "qa-reception");
    expect(mock.record).not.toHaveBeenCalled();
  });
  it("preserves the accountant's existing receipt-page printing without expanding other print permissions", async () => {
    mock.session.mockResolvedValue({ username: "qa-accountant", role: "accountant" });
    mock.record.mockResolvedValue(0);
    expect((await log("receipt")).status).toBe(200);
    expect((await log("invoice")).status).toBe(403);
    expect(mock.record).toHaveBeenCalledTimes(1);
  });
  it("does not register an absent receipt", async () => {
    mock.payment.mockResolvedValue(null);
    expect((await log("receipt")).status).toBe(404);
    expect(mock.record).not.toHaveBeenCalled();
  });
  it("does not change the non-receipt fallback", async () => {
    mock.record.mockRejectedValue(new Error("synthetic unavailable"));
    const result = await log("invoice");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ previous: 0, reprint: false });
  });
});

describe("cashier print counters follow current document rights", () => {
  it.each([["invoice", "canViewInvoices"], ["voucher", "canViewExpenses"]])("does not mutate %s counter after same-session grant revocation", async (kind, key) => {
    mock.session.mockResolvedValue({ username: "synthetic-cashier", role: "cashier" });
    mock.record.mockResolvedValue(0);
    expect((await log(kind)).status).toBe(200);
    expect(mock.record).toHaveBeenCalledTimes(1);
    mock.liveGrant.mockImplementation(async (_session, grant) => grant !== key);
    expect((await log(kind)).status).toBe(403);
    expect(mock.record).toHaveBeenCalledTimes(1);
  });
  it("keeps statement counters behind the cashier ledger grant", async () => {
    mock.session.mockResolvedValue({ username: "synthetic-cashier", role: "cashier", financeAccess: { viewPatientLedger: false } });
    expect((await log("statement")).status).toBe(403);
    expect(mock.record).not.toHaveBeenCalled();
  });
});
