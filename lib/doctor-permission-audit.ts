import { isWorkspaceLimit, isolatedWorkspaceLimits } from "./ortho-workspace-limits";
import { parseDoctorPermissions, type DoctorPermissions } from "./doctor-permissions";

const keys = new Set(["canViewAllAppointments", "canOverrideCapacity", "canAddPatient"]);

/** Applies only after the existing request validation and effective-delta calculation.
 * Select the detailed format only. Other doctor deltas use a generic event in the same transaction. */
export function isIsolatedDoctorPermissionChange(patch: object, delta: Partial<DoctorPermissions> | undefined): boolean {
  return Object.keys(patch).length === 0 && (isolatedWorkspaceLimits(delta) || Boolean(delta && Object.keys(delta).length &&
    Object.entries(delta).every(([key, value]) => keys.has(key) && typeof value === "boolean")));
}

/** Redacted effective changes; absent fields keep the existing doctor defaults. */
export function doctorPermissionAuditChanges(before: string | null, delta: Partial<DoctorPermissions>) {
  const current = parseDoctorPermissions(before, "doctor");
  return Object.fromEntries(Object.entries(delta)
    .filter(([key, value]) => typeof value === "boolean" && (isWorkspaceLimit(key)
      ? (current[key] === true) !== value : keys.has(key) && current[key as keyof DoctorPermissions] !== value)));
}
