import type { SessionPayload } from "./auth";
import { expensePermitted } from "./staff-expense-policy";

/** Released voucher access is inherited until the account receives a specific decision. */
export function canReadExpenseVoucher(
  session: Pick<SessionPayload, "username" | "role" | "staffAccessOverrides" | "financeAccess">,
  _expense?: { createdBy: string | null },
): boolean {
  return expensePermitted(session, "view");
}
