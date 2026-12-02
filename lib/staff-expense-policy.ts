import type { SessionPayload } from "./auth";
import { financeAccessFor } from "./finance-permissions";
import { canHandleMoney, canViewMoney } from "./roles";
import { staffActionVisible, type StaffAccessAction } from "./staff-access-types";

export const expenseAction = { view:"finance.expenses.view", create:"finance.expenses.create", void:"finance.expenses.void", print:"finance.expenses.print" } as const;
type Subject = Pick<SessionPayload, "role" | "financeAccess" | "staffAccessOverrides">;
type ExpenseOperation = keyof typeof expenseAction;

export function expensePermitted(session: Subject, operation: ExpenseOperation) {
  const releasedView = session.role !== "reception" && canViewMoney(session.role);
  const releasedCreate = session.role !== "reception" && canHandleMoney(session.role)
    && (session.role !== "cashier" || session.financeAccess?.createExpenses === true);
  switch (operation) {
    case "view": return staffActionVisible(session, expenseAction.view, releasedView);
    case "create": return staffActionVisible(session, expenseAction.create, releasedCreate);
    case "void": return staffActionVisible(session, expenseAction.void, session.role === "admin")
      && staffActionVisible(session, expenseAction.view, releasedView);
    case "print": return staffActionVisible(session, expenseAction.print, releasedView)
      && staffActionVisible(session, expenseAction.view, releasedView);
  }
}

const section = {module:"مصروفات المركز", page:"/staff/expenses", allowDelegation:false};
export const expenseStaffActions: readonly StaffAccessAction[] = [
  { ...section, key:expenseAction.create, label:"إصدار سند صرف", scope:"مصروف في وردية مفتوحة. يتطلب الصرف المرتبط بمستحق صلاحية الاطلاع عليه.", legacy:(r,p)=>
    r!=="reception" && canHandleMoney(r) && (r!=="cashier" || financeAccessFor(r,p.financeAccess).createExpenses) },
  { ...section, key:expenseAction.void, label:"إبطال سند صرف", scope:"قيد معاكس بسبب موثق، مع حفظ أصل سند الصرف", dependencies:[expenseAction.view], legacy:r=>r==="admin" },
  { ...section, key:expenseAction.print, label:"طباعة سند صرف", scope:"سند الصرف المحدد ومرفقاته المصرح بها", dependencies:[expenseAction.view], legacy:r=>r!=="reception" && canViewMoney(r) },
];
