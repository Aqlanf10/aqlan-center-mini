import { formatMoney, type Currency } from "../../money";
import type { Role } from "../../roles";
import type { AiToolContext } from "../types";

export function effectiveRole(context: AiToolContext): Role {
  return (context.role ?? context.userRole ?? "doctor") as Role;
}

export function doctorScopeId(context: AiToolContext): number | undefined {
  const role = effectiveRole(context);
  if (role !== "doctor") return undefined;
  if (context.canViewAllPatients || context.permissions?.canViewAllPatients) return undefined;
  return context.doctorPartyId ?? undefined;
}

export function canSeePatientMoney(context: AiToolContext): boolean {
  const role = effectiveRole(context);
  if (role === "admin" || role === "reception") return true;
  return Boolean(context.permissions?.canViewPatientPayments || context.canViewClinicFinance);
}

export function formatDuesByCurrency(rows: ReadonlyArray<{ currency: Currency; dueMinor: number }>): string {
  const nonZero = rows.filter((r) => r.dueMinor !== 0);
  if (nonZero.length === 0) return "لا توجد مديونية متبقية (0)";
  return nonZero.map((r) => formatMoney(r.dueMinor, r.currency)).join(" | ");
}
