import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  requireSession: vi.fn(), liveGrant: vi.fn(), getSettings: vi.fn(), ratesFromSettings: vi.fn(),
  recordExpense: vi.fn(), voidExpense: vi.fn(), getExpense: vi.fn(), listExpenseAttachments: vi.fn(),
  storageStatus: vi.fn(), putFile: vi.fn(), recordExpenseAttachment: vi.fn(), recordAudit: vi.fn(),
  listPaymentsByDate: vi.fn(), listParties: vi.fn(), createParty: vi.fn(), getParty: vi.fn(), updateParty: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: boundary.requireSession }));
vi.mock("@/lib/staff-role-permissions-server", () => ({
  hasLiveStaffRolePermission: boundary.liveGrant,
  staffRolePermissionDenied: () => new Response(null, { status: 403 }),
}));
vi.mock("@/lib/db", () => ({ ...boundary, CLINIC_TIME_ZONE: "Asia/Aden", findUserByUsername: vi.fn(), listExpensesBetween: vi.fn() }));
vi.mock("@/lib/files", () => ({ storageStatus: boundary.storageStatus, putFile: boundary.putFile }));
import { POST as issue, DELETE as voidVoucher } from "@/app/api/expenses/route";
import { POST as quote } from "@/app/api/expenses/quote/route";
import { POST as attach } from "@/app/api/expenses/[id]/attachments/route";
import { PATCH as editParty } from "@/app/api/parties/[id]/route";
import { GET as parties, POST as addParty } from "@/app/api/parties/route";
import { GET as payables, POST as addPayable } from "@/app/api/payables/route";
import { GET as dailyPayments } from "@/app/api/payments/route";

const command = { category: "lab", amount: "10", currency: "YER", partyId: 82, payableId: 81 };
const settlement = {
  paymentCurrency: "YER", amountMinor: 10, paymentExchangeRate: 1, baseAmountMinor: 10,
  rateText: null, rateOverridden: false,
  payable: { id: 81, currency: "YER", exchangeRate: 1, settledMinor: 10, amountMinor: 12345, remainingBeforeMinor: 9876, remainingAfterMinor: 9866, maxPaymentMinor: 9876 },
  party: { id: 82, kind: "lab", guarded: true, prepayment: false, outstandingBeforeMinor: 23456, outstandingAfterMinor: 23446 },
};
const request = (body: unknown = command) => new Request("https://synthetic.invalid/api/expenses", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
beforeEach(() => {
  vi.resetAllMocks();
  boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-manager", role: "admin" });
  boundary.liveGrant.mockResolvedValue(true);
  boundary.getSettings.mockResolvedValue({});
  boundary.ratesFromSettings.mockReturnValue({});
  boundary.recordExpense.mockResolvedValue({ reason: null, quote: settlement, expense: { id: 90, amountMinor: 10, currency: "YER", payableAmountMinor: 12345 } });
  boundary.storageStatus.mockResolvedValue({ ready: false, message: "Synthetic unavailable storage" });
});

describe("explicit expense write vs private supplier balance read", () => {
  it("rejects revoked issue and quote rights before settings or database reads", async () => {
    boundary.liveGrant.mockImplementation(async (_session, key) => key !== "canCreateExpenses");
    expect((await issue(request())).status).toBe(403);
    expect((await quote(request())).status).toBe(403);
    expect(boundary.getSettings).not.toHaveBeenCalled();
    expect(boundary.recordExpense).not.toHaveBeenCalled();
  });
  it("retains the existing full authorized manager quote and issued snapshot", async () => {
    expect((await (await quote(request())).json()).quote).toEqual(settlement);
    expect((await (await issue(request())).json()).payableAmountMinor).toBe(12345);
  });
  it.each(["cashier", "admin"] as const)("permits the requested lawful %s issue while withholding wider supplier debt and bill amounts", async role => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-issuer", role, financeAccess: { createExpenses: true } });
    boundary.liveGrant.mockImplementation(async (_session, key) => key === "canCreateExpenses");
    const payload = await (await quote(request())).json();
    expect(payload.ok).toBe(true);
    expect(payload.quote.payable).toEqual({ id: 81, currency: "YER", exchangeRate: 1, settledMinor: 10 });
    expect(payload.quote.party).toEqual({ id: 82, kind: "lab", guarded: true, prepayment: false });
    const issued = await issue(request());
    expect(issued.status).toBe(201);
    expect(await issued.json()).toEqual({ id: 90, amountMinor: 10, currency: "YER" });
    boundary.recordExpense.mockResolvedValue({ reason: "exceeds_payable", quote: settlement, expense: null });
    const refused = await issue(request());
    expect(refused.status).toBe(409);
    const withheld = await refused.json();
    expect(withheld.code).toBe("exceeds_payable");
    expect(JSON.stringify(withheld)).not.toContain("9876");
    expect(JSON.stringify(withheld)).not.toContain("12345");
    expect(JSON.stringify(withheld)).not.toContain("23456");
  });
  it("does not reverse an unseen existing expense on write permission alone", async () => {
    boundary.liveGrant.mockImplementation(async (_session, key) => key !== "canViewExpenses");
    expect((await voidVoucher(new Request("https://synthetic.invalid/api/expenses?id=91", { method: "DELETE" }))).status).toBe(403);
    expect(boundary.voidExpense).not.toHaveBeenCalled();
  });
  it.each(["cashier", "admin"] as const)("allows evidence for the own voucher but not another worker's voucher for write-only %s", async role => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-issuer", role, financeAccess: { createExpenses: true } });
    boundary.liveGrant.mockImplementation(async (_session, key) => key === "canCreateExpenses");
    boundary.getExpense.mockResolvedValue({ id: 90, createdBy: "another-worker" });
    const params = { params: Promise.resolve({ id: "90" }) };
    expect((await attach(request(), params)).status).toBe(404);
    expect(boundary.storageStatus).not.toHaveBeenCalled();
    boundary.getExpense.mockResolvedValue({ id: 90, createdBy: "synthetic-issuer" });
    expect((await attach(request(), params)).status).toBe(503); // admitted, stops at synthetic unavailable storage
    expect(boundary.storageStatus).toHaveBeenCalledTimes(1);
    expect(boundary.putFile).not.toHaveBeenCalled();
  });
});

describe("daily payment list honors patient-read scope", () => {
  it.each(["admin", "accountant", "cashier"] as const)("denies revoked identity-bearing payment list for %s but preserves granted read", async role => {
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-reader", role, financeAccess: { viewPatientLedger: false } });
    boundary.liveGrant.mockImplementation(async (_session, key) => key !== "canViewPatientPayments");
    const req = new Request("https://synthetic.invalid/api/payments?date=2026-12-01");
    expect((await dailyPayments(req)).status).toBe(403);
    expect(boundary.listPaymentsByDate).not.toHaveBeenCalled();
    boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-reader", role, financeAccess: { viewPatientLedger: true } });
    boundary.liveGrant.mockResolvedValue(true);
    boundary.listPaymentsByDate.mockResolvedValue([{ id: 90 }]);
    expect(await (await dailyPayments(req)).json()).toEqual({ date: "2026-12-01", payments: [{ id: 90 }] });
  });
});

it("keeps cashier payee selector operational without directory notes, phones or commission percentages", async () => {
  boundary.requireSession.mockResolvedValue({ userId: 901, username: "synthetic-cashier", role: "cashier", financeAccess: { createExpenses: true } });
  boundary.listParties.mockResolvedValue([{ id: 81, name: "Supplier", kind: "supplier", isActive: true, phone: "secret", note: "private", commissionPercent: 29 }]);
  const result = await parties(new Request("https://synthetic.invalid/api/parties"));
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual([{ id: 81, name: "Supplier", kind: "supplier", isActive: true }]);
});

describe("administrative party-directory operation and commission view are independent", () => {
  const doctor = { id: 89, name: "Synthetic doctor", kind: "doctor", isActive: true, phone: "private-phone", note: "private-note", commissionPercent: 37 };
  const partyReq = (kind: string) => new Request("https://synthetic.invalid/api/parties", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Synthetic party", kind }),
  });
  const patchReq = () => new Request("https://synthetic.invalid/api/parties/89", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commissionPercent: 20 }),
  });
  it("revokes non-lab creation and commission mutation with finance-settings grant off, while a lab-directory grant remains functional", async () => {
    boundary.liveGrant.mockImplementation(async (_session, key) => key === "canManageLabDirectory");
    boundary.getParty.mockResolvedValue(doctor);
    expect((await addParty(partyReq("doctor"))).status).toBe(403);
    expect((await addParty(partyReq("supplier"))).status).toBe(403);
    expect((await editParty(patchReq(), { params: Promise.resolve({ id: "89" }) })).status).toBe(403);
    expect(boundary.createParty).not.toHaveBeenCalled();
    expect(boundary.updateParty).not.toHaveBeenCalled();
    boundary.createParty.mockResolvedValue({ ...doctor, kind: "lab" });
    expect((await addParty(partyReq("lab"))).status).toBe(201);
    boundary.liveGrant.mockResolvedValue(true);
    boundary.createParty.mockResolvedValue(doctor);
    expect((await addParty(partyReq("doctor"))).status).toBe(201);
    boundary.updateParty.mockResolvedValue({ ...doctor, commissionPercent: 20 });
    expect((await editParty(patchReq(), { params: Promise.resolve({ id: "89" }) })).status).toBe(200);
    expect(boundary.updateParty).toHaveBeenCalledTimes(1);
  });
  it("preserves picker identity under explicit private-directory and commission revocation", async () => {
    boundary.listParties.mockResolvedValue([doctor]);
    boundary.liveGrant.mockResolvedValue(false);
    expect(await (await parties(new Request("https://synthetic.invalid/api/parties?kind=doctor"))).json()).toEqual([
      { id: 89, name: "Synthetic doctor", kind: "doctor", isActive: true },
    ]);
    boundary.liveGrant.mockImplementation(async (_session, key) => key === "canEditFinanceSettings");
    const edited = await (await parties(new Request("https://synthetic.invalid/api/parties?kind=doctor"))).json();
    expect(edited[0]).toMatchObject({ note: "private-note", phone: "private-phone" });
    expect(edited[0]).not.toHaveProperty("commissionPercent");
    boundary.liveGrant.mockResolvedValue(true);
    expect(await (await parties(new Request("https://synthetic.invalid/api/parties?kind=doctor"))).json()).toEqual([doctor]);
  });
});

it("cashier cannot read or create supplier commitments even by invoking the route without the proxy", async () => {
  boundary.requireSession.mockResolvedValue({ username: "synthetic-cashier", role: "cashier", financeAccess: { createExpenses: true } });
  const req = new Request("https://synthetic.invalid/api/payables");
  expect((await payables(req)).status).toBe(403);
  expect((await addPayable(request())).status).toBe(403);
  expect(boundary.getSettings).not.toHaveBeenCalled();
});
