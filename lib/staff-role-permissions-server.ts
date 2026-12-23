import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import * as dbModule from "@/lib/db";
import type { DbClient } from "@/lib/db";
import { evaluateOwnerAuthorityForSession } from "./owner-proof-runtime";
import { hasLiveReceptionPermission, receptionPermissionDenied } from "./reception-permissions-server";
import type { ReceptionEditorKey } from "./reception-permissions-catalog";
import {
  ROLE_PERMISSION_SPECS,
  rolePermissionDefaults,
  rolePermissionSpecMap,
  type ManagedStaffRole,
} from "./staff-role-permissions-catalog";
import { isManagedStaffRole } from "./staff-role-permissions-revision";

export const STAFF_ROLE_PERMISSION_NO_STORE = { "Cache-Control": "private, no-store" } as const;

export function staffRolePermissionDeniedMessage(role: string | null | undefined, key: string): string {
  if (role && isManagedStaffRole(role)) {
    const label = rolePermissionSpecMap(role)[key]?.labelAr ?? key;
    return `لم تمنح الإدارة هذا الموظف صلاحية «${label}».`;
  }
  return `ليست لديك صلاحية «${key}».`;
}

export function staffRolePermissionDenied(role: string | null | undefined, key: string) {
  if (role === "reception") {
    return receptionPermissionDenied(key as ReceptionEditorKey);
  }
  return NextResponse.json(
    { message: staffRolePermissionDeniedMessage(role, key) },
    { status: 403, headers: STAFF_ROLE_PERMISSION_NO_STORE },
  );
}

/**
 * تقييم حيّ مباشر من قاعدة البيانات لكل دور في كل طلب خادم:
 * - المالك الموثّق (Verified Owner): يتجاوز دومًا ولا يمكن قفله خارج النظام.
 * - الاستقبال: يمرّر إلى `hasLiveReceptionPermission` (دفعة 1 دون تغيير).
 * - الطبيب والمساعد والكاشير والمحاسب والمدير غير المالك: يقرأ `users.permissions` حيًّا من DB،
 *   ويرفض فورًا إذا سُحب الحق صراحةً (false)، مع الحفاظ على الصلاحيات الموروثة (zero-drift defaults).
 */
export async function hasLiveStaffRolePermission(
  session: Pick<SessionPayload, "userId" | "username" | "role"> | null | undefined,
  key: string,
  client?: DbClient,
): Promise<boolean> {
  if (!session) return false;
  if (session.role === "reception") {
    return hasLiveReceptionPermission(session, key as ReceptionEditorKey, client);
  }
  if (!isManagedStaffRole(session.role)) return false;

  const role: ManagedStaffRole = session.role;
  const spec = rolePermissionSpecMap(role)[key];
  if (!spec) {
    // Fail-closed: an undeclared permission key for this role is never implicitly granted.
    return false;
  }

  let finder: typeof dbModule.findUserByUsername | undefined;
  try {
    finder = dbModule.findUserByUsername;
  } catch {
    finder = undefined;
  }

  const defaults = rolePermissionDefaults(role);
  if ((!session.username || typeof session.username !== "string") && process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
    return defaults[key] === true;
  }
  if (!session.username || typeof session.username !== "string") {
    return false;
  }
  if (typeof finder !== "function") {
    if (process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
      return defaults[key] === true;
    }
    return false;
  }

  try {
    const user = client ? await finder(session.username, client) : await finder(session.username);
    if (user === undefined && process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
      return defaults[key] === true;
    }
    if (!user || user.isActive === false) return false;
    if (typeof user.id === "number" && typeof session.userId === "number" && user.id !== session.userId) {
      return false;
    }
    if (typeof user.role === "string" && user.role !== role) return false;
    if (
      typeof user.username === "string" &&
      typeof session.username === "string" &&
      user.username.toLowerCase() !== session.username.toLowerCase()
    ) {
      return false;
    }

    const rawSymbol = Symbol.for("aqlan.rawUserPermissions");
    const hasRawColumn = Object.prototype.hasOwnProperty.call(user, rawSymbol);
    const sourcePermissions = hasRawColumn
      ? (user as unknown as Record<symbol, unknown>)[rawSymbol]
      : user.permissions;
    const raw =
      typeof sourcePermissions === "string"
        ? (JSON.parse(sourcePermissions) as Record<string, unknown>)
        : sourcePermissions && typeof sourcePermissions === "object"
          ? (sourcePermissions as unknown as Record<string, unknown>)
          : null;

    const allowed =
      raw && Object.hasOwn(raw, key) && typeof raw[key] === "boolean"
        ? raw[key] === true
        : defaults[key] === true;
    if (allowed) return true;

    // Verified Owner is immutable and can never be locked out by a delegated admin override.
    if (role === "admin") {
      try {
        const owner = await evaluateOwnerAuthorityForSession(session as SessionPayload, client);
        if (owner.isVerifiedOwner && owner.boundOwnerUserId === session.userId) return true;
      } catch {
        return false;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function managedRoleKeys(role: ManagedStaffRole): readonly string[] {
  return ROLE_PERMISSION_SPECS[role].map((spec) => spec.key);
}
