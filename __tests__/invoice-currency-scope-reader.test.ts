import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sessionCredentialVersion, type SessionPayload } from "../lib/auth";
import { INVOICE_CURRENCY_SCOPE_MESSAGES } from "../lib/invoice-currency-scope";

const mocks = vi.hoisted(() => ({
  query: vi.fn(), release: vi.fn(), accountRow: vi.fn(), invoice: vi.fn(),
  position: vi.fn(), account: vi.fn(), catalog: vi.fn(), hash: vi.fn(),
}));
vi.mock("../lib/db", () => ({
  CLINIC_TIME_ZONE: "Asia/Aden", ensureSchema: vi.fn(),
  getPool: () => ({ connect: async () => ({ query: mocks.query, release: mocks.release }) }),
  getInvoice: mocks.invoice, correctInvoiceInTransaction: vi.fn(), getSettingsInTransaction: vi.fn(),
  insertAuditRow: vi.fn(), lockPlanItemsBilledBy: vi.fn(), recomputePlanTotal: vi.fn(),
}));
vi.mock("../lib/debt-installments-db", () => ({
  DebtRepaymentError: class extends Error { constructor(public code: string, message: string) { super(message); } },
  debtRequestHash: mocks.hash, readDebtPosition: mocks.position, writeDebtRepaymentInTransaction: vi.fn(),
}));
vi.mock("../lib/debt-account-position", () => ({ debtAccountDue: mocks.account, lockDebtAccountForSchedule: vi.fn() }));
vi.mock("../lib/invoice-identity-amendments", () => ({ invoiceIdentityCatalog: mocks.catalog, validateInvoiceIdentityAmendments: vi.fn() }));
vi.mock("../lib/invoice-settlement-position", () => ({ readInvoiceSettlementPosition: async () => ({ lineageInvoiceIds: [11, 12] }) }));
vi.mock("../lib/invoice-currency-reclassification", () => ({ ReclassificationProofError: class extends Error {}, planCurrencyReclassification: vi.fn() }));
vi.mock("../lib/invoice-clinical-linkage", () => ({ invoiceQuantityAllowed: vi.fn() }));
vi.mock("../lib/debt-installments", () => ({ validateDebtRepaymentTerms: vi.fn() }));
vi.mock("../lib/invoice-correction", () => ({ planInvoiceRevision: vi.fn() }));
vi.mock("../lib/money", () => ({ parseAmount: vi.fn() }));
vi.mock("../lib/schedule", () => ({ clinicDateString: vi.fn() }));
vi.mock("../lib/invoice-correction-coverage", () => ({ INVOICE_APPROVED_WORK_SQL: "TRUE" }));
// Keep both the public reader and its currency adapter real: the adapter's thrown
// scope error must pass through contextInTx's actual catch into the GET projection.
import { readInvoiceRevision } from "../lib/invoice-revision-db";
let session: SessionPayload;
const employee = { id: 1, username: "synthetic", role: "admin", is_active:true, password_hash:"test-hash",
  permissions:null, party_id:null, created_us:"1", staff_access:null };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "synthetic-invoice-currency-read-snapshot-secret");
  vi.stubEnv("STAFF_VERIFIED_OWNER_USER_ID", undefined);
  vi.stubEnv("STAFF_VERIFIED_OWNER_ACCOUNT_KEY", undefined);
  session = {role:"admin", username:"synthetic", userId:1, expiresAt:Date.now()+3600000, credentialVersion:sessionCredentialVersion("test-hash")};
  mocks.accountRow.mockReturnValue([employee]);
  mocks.invoice.mockResolvedValue({ id: 12, patientId: 17, baseCurrency: "YER", items: [] });
  mocks.position.mockResolvedValue({ sourceSnapshot: { payments: [] }, settledMinor: 0, remainingMinor: 2500, settlementProofHash: "proof" });
  mocks.account.mockResolvedValue({ due: 2500 });
  mocks.catalog.mockResolvedValue({ services: [], doctors: [] });
  mocks.hash.mockReturnValue("source-hash");
});
afterEach(() => vi.unstubAllEnvs());
it.each([
  ["PLAN_LINKED_LINEAGE", "plan_linked_lineage"],
  ["INDEPENDENT_ITEM_SOURCE", "independent_item_source"],
  ["ALREADY_RECLASSIFIED", "already_reclassified"],
] as const)("the actual reader catches and exposes %s without writes", async (reason, fact) => {
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM users WHERE id=")) return {rows:mocks.accountRow()};
    if (sql.includes("SELECT patient_id FROM invoices WHERE id=")) return {rows:[{patient_id:17}]};
    if (sql.includes("AS plan_linked_lineage")) return { rows: [{ plan_linked_lineage: false, independent_item_source: false, already_reclassified: false, [fact]: true }] };
    if (sql.includes("AS bound")) return { rows: [{ bound: false }] };
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || /^\s*SELECT\b/.test(sql)) return { rows: [] };
    throw new Error(`Unexpected statement: ${sql}`);
  });
  const result = await readInvoiceRevision(12, session);
  expect(result.currencyCorrection).toEqual({ available: false, targetCurrency: "SAR", targets: [], options: [], settledMinor: 0, accountDueMinor: 0, reasonCodes: [reason], message: INVOICE_CURRENCY_SCOPE_MESSAGES[reason] });
  expect(mocks.hash).toHaveBeenCalledWith(expect.objectContaining({ currencyCorrection: result.currencyCorrection }));
  expect(mocks.query.mock.calls.map(([sql]) => sql).join(" ")).not.toMatch(/FOR SHARE|FOR UPDATE/i);
  expect(mocks.accountRow.mock.invocationCallOrder[0]).toBeLessThan(mocks.invoice.mock.invocationCallOrder[0]);
  expect(mocks.query.mock.calls[0][0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  expect(mocks.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");
  expect(mocks.release).toHaveBeenCalledWith(false);
});
it.each([
  {row:null},
  {row:{...employee, role:"doctor"}},
  {row:{...employee, staff_access:{revision:1, overrides:{"finance.invoices.correct":false}, delegable:[]}}},
])("rejects a missing, demoted or individually revoked administrator before reading invoice facts", async ({row}) => {
  mocks.query.mockImplementation(async (sql:string) => {
    if (sql.includes("FROM users WHERE id=")) return {rows:row ? [row] : []};
    if (/^(BEGIN|ROLLBACK)/.test(sql)) return {rows:[]};
    throw new Error(`Unexpected statement: ${sql}`);
  });
  await expect(readInvoiceRevision(12, session)).rejects.toMatchObject({ code: "unauthorized" });
  expect(mocks.invoice).not.toHaveBeenCalled();
  expect(mocks.position).not.toHaveBeenCalled();
  const statements = mocks.query.mock.calls.map(([sql]) => sql);
  expect(statements).toEqual(["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", expect.stringContaining("FROM users WHERE id="), "ROLLBACK"]);
  expect(mocks.release).toHaveBeenCalledWith(false);
});
