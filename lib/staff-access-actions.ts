import { parseDoctorPermissions } from "./doctor-permissions";
import { clinicStaffActions } from "./staff-access-clinic";
import { financeStaffActions } from "./staff-access-finance";
import { opsStaffActions } from "./staff-access-ops";
import type { StaffAccessAction } from "./staff-access-types";

export const STAFF_ACCESS_ACTIONS: readonly StaffAccessAction[] = [
  ...clinicStaffActions, ...financeStaffActions, ...opsStaffActions,
];

const definitions = new Map(STAFF_ACCESS_ACTIONS.map(action => [action.key, action]));

export function staffActionDefinition(key: string): StaffAccessAction | undefined {
  return definitions.get(key);
}

export function legacyStaffAction(key: string, role: string, rawPermissions: unknown): boolean {
  return definitions.get(key)?.legacy(role, parseDoctorPermissions(rawPermissions, role)) ?? false;
}
