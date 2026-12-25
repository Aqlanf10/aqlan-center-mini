import type { SessionPayload } from "./auth";
import type { Expense } from "./db";
import type { SettlementQuote } from "./supplier-payments";
import { hasLiveStaffRolePermission } from "./staff-role-permissions-server";

/**
 * Issuing a voucher is not permission to enumerate the supplier's debt.
 * Existing manager financial/supplier privileges retain the exact full quote.
 * A cashier remains authorized to make the requested lawful payment, but sees
 * only that transaction's amounts/rates, never the outstanding-before/after,
 * original bill total or maximum payable. The canonical DB calculation and
 * validation remain unchanged.
 */
export async function canReadExpenseSettlementBalances(session: SessionPayload): Promise<boolean> {
  if (session.role !== "admin") return false;
  return await hasLiveStaffRolePermission(session, "canViewClinicFinance") ||
    await hasLiveStaffRolePermission(session, "canManageSupplierFinance");
}

export function projectExpenseSettlementQuote(quote: SettlementQuote | null, full: boolean) {
  if (!quote || full) return quote;
  return {
    paymentCurrency: quote.paymentCurrency,
    amountMinor: quote.amountMinor,
    paymentExchangeRate: quote.paymentExchangeRate,
    baseAmountMinor: quote.baseAmountMinor,
    rateText: quote.rateText,
    rateOverridden: quote.rateOverridden,
    payable: quote.payable ? {
      id: quote.payable.id,
      currency: quote.payable.currency,
      exchangeRate: quote.payable.exchangeRate,
      settledMinor: quote.payable.settledMinor,
    } : null,
    party: quote.party ? {
      id: quote.party.id,
      kind: quote.party.kind,
      guarded: quote.party.guarded,
      prepayment: quote.party.prepayment,
    } : null,
  };
}

export function projectIssuedExpense(expense: Expense | null, full: boolean) {
  if (!expense || full) return expense;
  // All remaining values describe the actual voucher being issued; the
  // original payable's total belongs to the supplier's wider ledger.
  const { payableAmountMinor: _hiddenBillTotal, ...issued } = expense;
  return issued;
}
