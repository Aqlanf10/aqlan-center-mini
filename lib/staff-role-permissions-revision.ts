import { createHash } from "node:crypto";
import { isRole } from "./roles";
import { storedPermissionOrigins } from "./permission-origin-state";
import { classifyStaffPermissionEnvelope, isPlainCapabilityRecord } from "./staff-permission-envelope";
import {
  ROLE_PERMISSION_SPECS,
  findMissingRolePrerequisites,
  rolePermissionDefaults,
  type ManagedStaffRole,
  type RoleMissingPrerequisiteIssue,
} from "./staff-role-permissions-catalog";

export interface StaffRoleAuthorityRow {
  id: number;
  role: string;
  is_active: boolean;
  permissions: string | null;
}

export function isManagedStaffRole(role: string): role is ManagedStaffRole {
  return isRole(role) && role !== "reception";
}

export function staffRolePermissionRevision(row: StaffRoleAuthorityRow): string | null {
  if (!isManagedStaffRole(row.role) || !Number.isSafeInteger(row.id) || row.id <= 0) return null;
  if (classifyStaffPermissionEnvelope(row.permissions).kind !== "legacy") return null;
  return createHash("sha256")
    .update(JSON.stringify([2, row.id, row.role, row.is_active, row.permissions]))
    .digest("hex");
}

function readEffectiveRoleGrants(role: ManagedStaffRole, raw: Record<string, unknown> | null): Record<string, boolean> {
  const defaults = rolePermissionDefaults(role);
  const out: Record<string, boolean> = { ...defaults };
  if (!raw) return out;
  for (const spec of ROLE_PERMISSION_SPECS[role]) {
    if (typeof raw[spec.key] === "boolean") {
      out[spec.key] = raw[spec.key] as boolean;
    }
  }
  return out;
}

export function staffRolePermissionsView(row: StaffRoleAuthorityRow) {
  const revision = staffRolePermissionRevision(row);
  if (!revision || row.is_active !== true || !isManagedStaffRole(row.role)) return null;
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (envelope.kind !== "legacy") return null;
  const grants = readEffectiveRoleGrants(row.role, envelope.value);
  return {
    role: row.role,
    revision,
    grants,
    origins: storedPermissionOrigins(ROLE_PERMISSION_SPECS[row.role].map((spec) => spec.key), envelope.value),
  };
}

export function parseStaffRoleGrantPatch(role: ManagedStaffRole, raw: unknown): Record<string, boolean> | null {
  if (!isPlainCapabilityRecord(raw)) return null;
  const allowed = new Set(ROLE_PERMISSION_SPECS[role].map((spec) => spec.key));
  const keys = Object.keys(raw);
  if (!keys.length || keys.some((key) => !allowed.has(key) || typeof raw[key] !== "boolean")) {
    return null;
  }
  return Object.fromEntries(keys.map((key) => [key, raw[key] as boolean]));
}

export type StaffRolePatchResult =
  | { readonly kind: "unsupported" }
  | { readonly kind: "invalid" }
  | { readonly kind: "conflict"; readonly view: NonNullable<ReturnType<typeof staffRolePermissionsView>> }
  | { readonly kind: "unchanged"; readonly view: NonNullable<ReturnType<typeof staffRolePermissionsView>> }
  | { readonly kind: "missing_prerequisites"; readonly missingPrerequisites: RoleMissingPrerequisiteIssue[] }
  | {
      readonly kind: "changed";
      readonly role: ManagedStaffRole;
      readonly saved: string;
      readonly view: NonNullable<ReturnType<typeof staffRolePermissionsView>>;
      readonly modified: string[];
      readonly granted: string[];
      readonly revoked: string[];
    };

export function applyStaffRoleGrantPatch(
  row: StaffRoleAuthorityRow,
  expectedRevision: string,
  changes: unknown,
): StaffRolePatchResult {
  const view = staffRolePermissionsView(row);
  const envelope = classifyStaffPermissionEnvelope(row.permissions);
  if (!view || envelope.kind !== "legacy" || !isManagedStaffRole(row.role)) {
    return { kind: "unsupported" };
  }
  if (view.revision !== expectedRevision) return { kind: "conflict", view };
  const validated = parseStaffRoleGrantPatch(row.role, changes);
  if (!validated) return { kind: "invalid" };

  const orderedKeys = ROLE_PERMISSION_SPECS[row.role].map((spec) => spec.key);
  const modified = orderedKeys.filter(
    (key) => typeof validated[key] === "boolean" && validated[key] !== view.grants[key],
  );
  if (!modified.length) return { kind: "unchanged", view };

  const nextGrants: Record<string, boolean> = { ...view.grants };
  for (const key of modified) nextGrants[key] = validated[key];

  const missingPrerequisites = findMissingRolePrerequisites(row.role, nextGrants);
  if (missingPrerequisites.length > 0) {
    return { kind: "missing_prerequisites", missingPrerequisites };
  }

  const rest = { ...(envelope.value ?? {}) };
  for (const key of modified) rest[key] = validated[key];
  const saved = JSON.stringify(rest);
  const after = staffRolePermissionsView({ ...row, permissions: saved });
  if (!after) return { kind: "invalid" };

  const granted = modified.filter((key) => after.grants[key] === true);
  const revoked = modified.filter((key) => after.grants[key] === false);
  return { kind: "changed", role: row.role, saved, view: after, modified, granted, revoked };
}
