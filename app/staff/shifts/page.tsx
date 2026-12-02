import { notFound } from "next/navigation";
import { requireSession } from "@/lib/session";
import { canOperateShift, legacyShiftTotals, shiftAction } from "@/lib/staff-shift-policy";
import { findUserByUsername } from "@/lib/db";
import { staffActionVisible } from "@/lib/staff-access-types";
import { StaffShifts } from "@/components/finance/StaffShifts";

export const dynamic = "force-dynamic";
export default async function StaffShiftPage() {
  const session = await requireSession();
  if (!session) notFound();
  const employee = await findUserByUsername(session.username);
  if (!employee || (!canOperateShift(session) && !staffActionVisible(session, shiftAction.view, legacyShiftTotals(session.role, employee.permissions)))) notFound();
  return <StaffShifts username={session.username} />;
}
