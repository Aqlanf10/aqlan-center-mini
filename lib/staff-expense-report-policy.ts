import { staffActionVisible, type StaffAccessOverrides } from "./staff-access-types";

export type ExpenseReportOperation = "view" | "print" | "export";

export function expenseReportAllowed(session: {role: string; staffAccessOverrides?: StaffAccessOverrides} | null | undefined,
  operation: ExpenseReportOperation): boolean {
  if (!session) return false;
  const legacy = session.role === "admin";
  return staffActionVisible(session, "finance.expense-payees.view", legacy)
    && (operation === "view" || staffActionVisible(session, `finance.expense-payees.${operation}`, legacy));
}
