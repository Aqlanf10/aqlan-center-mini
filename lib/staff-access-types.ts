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
  /** Only the verified owner may assign this action. Execution still requires an explicit grant. */
  requiresVerifiedOwnerGrant?: boolean;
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

/** HTTP representations. The editor never accepts an actor, owner flag, role or revision counter. */
export interface StaffAccessSummary {
  id: number;
  username: string;
  displayName: string;
  role: string;
  isActive: boolean;
  isOwner: boolean;
  isSelf: boolean;
}

export interface StaffAccessDirectory {
  users: StaffAccessSummary[];
  total: number;
  ownerVerified: boolean;
}

export interface StaffAccessTarget extends StaffAccessSummary {
  actions: StaffAccessActionView[];
  revision: string;
  editable: boolean;
  canManageDelegation: boolean;
  grants: Record<string, boolean>;
  defaults: Record<string, boolean>;
  overrides: Record<string, boolean>;
  eligible: string[];
  delegable: string[];
  delegated: string[];
  delegationOptions: string[];
}

export interface StaffAccessEdit {
  reason: string;
  expectedRevision: string;
  grants: Record<string, boolean | null>;
  delegable?: string[];
}

export interface StaffAccessActionView {
  key: string;
  label: string;
  module: string;
  scope: string;
  page: string;
  dependencies?: readonly string[];
}
