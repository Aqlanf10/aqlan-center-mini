import { isWorkspaceLimit } from "./ortho-workspace-limits";
import { canDoctorViewClinicProfits, canDoctorViewClinicRevenue, DEFAULT_DOCTOR_PERMISSIONS,
  parseDoctorPermissions, type DoctorPermissions } from "./doctor-permissions";
import { classifyStaffPermissionEnvelope } from "./staff-permission-envelope";

// Only independently enforced controls exposed in the five doctor panels.
// Evaluate the gates in commission-access, patient-access and executive, not
// only the raw booleans. Scope, revenue and all other gates stay unchanged.
function effective(p: DoctorPermissions, linked: boolean) {
  const all = canDoctorViewClinicRevenue(p) || p.canViewOtherDoctorsAccounts;
  return {
    canViewAllAppointments: p.canViewAllAppointments,
    canOverrideCapacity: p.canOverrideCapacity,
    canAddPatient: p.canAddPatient,
    canViewCostPrices: p.canViewCostPrices,
    canViewServicePrices: p.canViewServicePrices,
    canViewExpenses: p.canViewExpenses,
    canViewClinicProfits: canDoctorViewClinicProfits(p),
    canViewOwnCommissions: p.canViewOwnCommissions && (linked || all),
    canViewOtherDoctorsAccounts: p.canViewOwnCommissions && all,
    canViewPatientPayments: linked && p.canViewPatientPayments,
    canViewXrays: linked && p.canViewXrays,
    canUploadXrays: linked && p.canUploadXrays,
  };
}

function strictFlags(raw: string | null) {
  const parsed = classifyStaffPermissionEnvelope(raw);
  if (parsed.kind !== "legacy") return null;
  const flags = parsed.value ?? {};
  for (const [key, value] of Object.entries(flags)) {
    if (!isWorkspaceLimit(key) && !Object.hasOwn(DEFAULT_DOCTOR_PERMISSIONS, key)) return null;
    if (key === "financialScope" ? value !== "own_commissions_only" && value !== "clinic_and_own"
      : typeof value !== "boolean") return null;
  }
  return flags;
}

/** Compare the actual locked old and RETURNING documents. Never infer a
 * withdrawal from a submitted false alone, or discard unknown document data. */
export function provenDoctorRevocations(before: string | null, after: string | null,
  delta: Partial<DoctorPermissions>, linked: boolean): string[] | null {
  const old = strictFlags(before), next = strictFlags(after);
  const keys = Object.keys(delta).sort();
  if (!old || !next || !keys.length) return null;
  const a = parseDoctorPermissions(old), b = parseDoctorPermissions(next);
  const prior = effective(a, linked), now = effective(b, linked);
  for (const name of new Set([...Object.keys(old), ...Object.keys(next), ...keys])) {
    const key = name as keyof typeof prior;
    if (Object.hasOwn(delta, name)) {
      if (!Object.hasOwn(prior, name) || delta[key] !== false || next[key] !== false ||
          !a[key] || !prior[key] || now[key]) return null;
    } else if (old[key] !== next[key]) return null;
  }
  if (a.financialScope !== b.financialScope ||
      (Object.keys(now) as (keyof typeof now)[]).some(key => now[key] && !prior[key])) return null;
  return keys;
}
