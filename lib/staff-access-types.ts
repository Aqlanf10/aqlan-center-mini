import type { DoctorPermissions } from "./doctor-permissions";

/** These entries describe executable, resource-scoped operations. Role defaults
 * are evaluated per employee; an absent override keeps the released decision. */
export interface StaffAccessAction {
  key: string;
  module: string;
  label: string;
  scope: string;
  page: string;
  dependencies?: readonly string[];
  eligibleRoles?: readonly string[];
  allowDelegation?: boolean;
  ownerOnly?: boolean;
  legacy: (role: string, permissions: DoctorPermissions) => boolean;
}

export type StaffAccessOverrides = Readonly<Record<string, boolean>>;

export function staffActionVisible(
  session: { staffAccessOverrides?: StaffAccessOverrides } | null | undefined,
  key: string,
  legacyAllowed: boolean,
): boolean {
  return session?.staffAccessOverrides?.[key] ?? legacyAllowed;
}
