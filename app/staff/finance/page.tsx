import { notFound } from "next/navigation";
import { findUserByUsername } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { parseDoctorPermissions } from "@/lib/doctor-permissions";
import { shiftActions } from "@/lib/staff-shift-policy";
import { financeStaffActions } from "@/lib/staff-access-finance";
import { staffActionAllowed } from "@/lib/staff-action-access";
import { StaffFinanceWorkspace } from "./StaffFinanceWorkspace";

export const dynamic = "force-dynamic";

export default async function StaffFinancePage({ searchParams }: {searchParams: Promise<{ patientId?: string }>}) {
  const session = await requireSession();
  if (!session) notFound();
  const employee = await findUserByUsername(session.username);
  if (!employee || !employee.isActive || employee.id !== session.userId || employee.role !== session.role) notFound();
  const permissions = employee.permissions ?? parseDoctorPermissions(null, employee.role);
  const workspaceActions = [...financeStaffActions, ...shiftActions].filter(action => action.page === "/staff/finance");
  const allowed = await Promise.all(workspaceActions.map(async action =>
    await staffActionAllowed(session, action.key, action.legacy(employee.role, permissions)) ? action.key : null));
  const keys = allowed.filter((key): key is string => key !== null);
  if (await staffActionAllowed(session, "finance.invoices.cancel", false)) keys.push("finance.invoices.cancel");
  if (keys.length === 0) notFound();
  const id = Number((await searchParams).patientId);
  return <StaffFinanceWorkspace key={JSON.stringify([session.userId, keys, id])} actor={session.username}
    allowed={keys} initialPatientId={Number.isSafeInteger(id) && id > 0 ? String(id) : ""} />;
}
