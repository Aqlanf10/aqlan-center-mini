import { isWorkspaceLimit } from "./ortho-workspace-limits";
import { DEFAULT_DOCTOR_PERMISSIONS, parseDoctorPermissions, type DoctorPermissions } from "./doctor-permissions";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";

const knownKeys = Object.keys(DEFAULT_DOCTOR_PERMISSIONS) as (keyof DoctorPermissions)[];

export function doctorPermissionsDraftChanged(before: DoctorPermissions, draft: DoctorPermissions): boolean {
  return knownKeys.some((key) => before[key] !== draft[key]);
}

/** Diffs known values against the fresh raw row's effective view. A normalized full
 * form must not materialize absent fields or rewrite unchanged explicit false fields. */
export function doctorPermissionDraftDelta(persisted: string | null, draft: unknown): Partial<DoctorPermissions> | null {
  if (!isPlainCapabilityRecord(draft)) return null;
  const envelope = classifyStaffPermissionEnvelope(persisted);
  if (envelope.kind !== "legacy") return null;
  const current = parseDoctorPermissions(persisted, "doctor");
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(draft)) {
    if (key === "moduleVisibility") continue;
    if (isWorkspaceLimit(key)) {
      if (typeof value !== "boolean") return null;
      if (value !== (current[key] === true)) entries.push([key, value]);
      continue;
    }
    if (!knownKeys.some((known) => known === key) || (key === "financialScope"
      ? value !== "own_commissions_only" && value !== "clinic_and_own"
      : typeof value !== "boolean")) return null;
    if (value !== current[key as keyof DoctorPermissions]) entries.push([key, value]);
  }
  const delta = Object.fromEntries(entries) as Partial<DoctorPermissions>;
  // Legacy rows infer financialScope from revenue flags when it is absent. If
  // the submitted form states the old inferred scope while changing those flags,
  // retain the submitted scope rather than accidentally changing its meaning.
  if (entries.length && Object.hasOwn(draft, "financialScope") &&
      draft.financialScope !== parseDoctorPermissions({ ...envelope.value, ...delta }, "doctor").financialScope) {
    delta.financialScope = draft.financialScope as DoctorPermissions["financialScope"];
  }
  return delta;
}
