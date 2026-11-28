import { beforeEach, describe, expect, it, vi } from "vitest";
const deps = vi.hoisted(() => ({ allowed: vi.fn(), query: vi.fn(), snapshot: vi.fn(), access: vi.fn() }));
vi.mock("../lib/reception-collection-scope", () => ({ readReceptionMoneyPermissions: deps.allowed }));
vi.mock("../lib/patient-access", () => ({ canAccessPatient: deps.access, canViewPatientMoney: deps.access }));
vi.mock("../lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden", getPool: () => ({ query: deps.query }), patientStatementSnapshot: deps.snapshot,
  ledgerBalancesByCurrency: () => Object.fromEntries(["YER","USD","SAR"].map(currency =>
    [currency, { dueMinor: currency === "YER" ? 60 : 0, collectedMinor: currency === "YER" ? 40 : 0 }])),
}));
import { readReceptionPatientAccount } from "../lib/reception-patient-account";
import { receptionRead } from "../app/api/patients/[id]/reception-read";
import type { SessionPayload } from "../lib/auth";

const desk = { role: "reception", username: "desk" } as SessionPayload;
beforeEach(() => {
  vi.resetAllMocks();
  deps.access.mockResolvedValue(true);
  deps.query.mockResolvedValue({ rows: [{ openVisitId: null }] });
  deps.snapshot.mockResolvedValue({
    ledger: { invoices: [], openings: [], payments: ["desk","other-desk"].map((createdBy, index) => ({
      id: index + 1, patientId: 7, createdBy, amountMinor: 20, currency: "YER", kind: "payment",
    })) },
    plans: [], planCurrencies: {}, historicalAgreements: [],
    reception: { openings: [], due: { currencies: [{ currency: "YER", currentBalanceMinor: 60,
      dueNowMinor: 25, otherRemainingMinor: 35, sources: [] }] } },
  });
});

describe("reception account collection and receipt controls", () => {
  it.each([[false, false], [false, true], [true, false], [true, true]])(
    "collection %s and own receipt print %s preserve balance and installment reads", async (collect, print) => {
    deps.allowed.mockResolvedValue({ canCollectPayments: collect, canPrintOwnReceipts: print });
    const response = await receptionRead(new Request("http://localhost/api/patients/7?projection=reception-money"), desk, "7");
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.canCollect).toBe(collect);
    expect(data.balances.find((b: {currency:string}) => b.currency === "YER")).toMatchObject({ dueMinor: 60, scheduledDueMinor: 25 });
    expect(data.receipts.map((r: {canPrint:boolean}) => r.canPrint)).toEqual([print,false]);
    const expanded = await readReceptionPatientAccount(7, "desk", true);
    expect(expanded.invoiceWorkspace?.payments.map(r => r.canPrint)).toEqual([print,false]);
    expect(deps.allowed).toHaveBeenCalledWith(expect.objectContaining({query: deps.query}), "desk");
  });
  it("preserves account and installment reads when the authority for collecting cannot be verified", async () => {
    deps.allowed.mockRejectedValue(new Error("scope unavailable"));
    const account = await readReceptionPatientAccount(7, "desk");
    expect(account.canCollect).toBe(false);
    expect(account.balances.find(b => b.currency === "YER")?.dueMinor).toBe(60);
    expect(account.receipts.every(r => !r.canPrint)).toBe(true);
  });
});
