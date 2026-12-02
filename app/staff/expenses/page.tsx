import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { expensePermitted } from "@/lib/staff-expense-policy";
import { StaffExpenses } from "./StaffExpenses";

export const dynamic = "force-dynamic";
export default async function ExpenseWorkspace() {
  const session = await requireSession();
  if (!session) notFound();
  const view = expensePermitted(session, "view");
  const create = expensePermitted(session, "create");
  if (!view && !create) notFound();
  return <StaffExpenses key={session.userId} view={view} create={create}
    mayVoid={expensePermitted(session, "void")} mayPrint={expensePermitted(session, "print")} />;
}
