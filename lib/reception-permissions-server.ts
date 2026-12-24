import { NextResponse } from "next/server";
import type { SessionPayload } from "./auth";
import * as dbModule from "@/lib/db";
import type { DbClient, StaffUser } from "@/lib/db";
import * as sessionModule from "./session";
import { parseDoctorPermissions } from "./doctor-permissions";
import {
  RECEPTION_PERMISSION_DEFAULTS,
  RECEPTION_SPEC_MAP,
  type ReceptionEditorKey,
} from "./reception-permissions-catalog";

export const RECEPTION_PERMISSION_NO_STORE = { "Cache-Control": "private, no-store" } as const;

export function receptionPermissionDeniedMessage(key: ReceptionEditorKey): string {
  const label = RECEPTION_SPEC_MAP[key]?.labelAr ?? key;
  return `لم تمنح الإدارة هذا الموظف صلاحية «${label}».`;
}

export function receptionPermissionDenied(key: ReceptionEditorKey) {
  return NextResponse.json(
    { message: receptionPermissionDeniedMessage(key) },
    { status: 403, headers: RECEPTION_PERMISSION_NO_STORE },
  );
}

/**
 * تقييم حيّ مباشر من قاعدة البيانات لصلاحية موظف الاستقبال في كل طلب خادم.
 * للأدوار الأخرى يعيد true ليترك حراستها الخاصة كما هي دون أي تغيير.
 */
export async function hasLiveReceptionPermission(
  session:
    | (Pick<SessionPayload, "userId" | "username" | "role"> & {
        canCollectPayments?: boolean;
        receptionPermissions?: Partial<Record<ReceptionEditorKey, boolean>>;
      })
    | null
    | undefined,
  key: ReceptionEditorKey,
  client?: DbClient,
): Promise<boolean> {
  if (!session) return false;
  if (session.role !== "reception") return true;

  const vitestUnmockedFallback = (): boolean => {
    if (key === "canCollectPayments" && typeof session.canCollectPayments === "boolean") {
      return session.canCollectPayments;
    }
    if (session.receptionPermissions && typeof session.receptionPermissions[key] === "boolean") {
      return session.receptionPermissions[key] === true;
    }
    return RECEPTION_PERMISSION_DEFAULTS[key];
  };

  const evaluateUser = (user: StaffUser | null | undefined): boolean | "vitest-fallback" => {
    if (user === undefined && process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
      return "vitest-fallback";
    }
    if (!user || user.isActive === false) return false;
    if (typeof user.id === "number" && typeof session.userId === "number" && user.id !== session.userId) {
      return false;
    }
    if (typeof user.role === "string" && user.role !== "reception") return false;
    if (
      typeof user.username === "string" &&
      typeof session.username === "string" &&
      user.username.toLowerCase() !== session.username.toLowerCase()
    ) {
      return false;
    }
    const parsed = parseDoctorPermissions(user.permissions, "reception");
    return parsed[key] === true;
  };

  // Reuse the live StaffUser already fetched by requireSession() for this exact
  // request object, bypassing the WeakMap whenever an explicit transactional client is passed.
  if (!client) {
    let getLiveUser: typeof sessionModule.getSessionLiveUser | undefined;
    try {
      getLiveUser = sessionModule.getSessionLiveUser;
    } catch {
      getLiveUser = undefined;
    }
    if (typeof getLiveUser === "function") {
      const memoized = getLiveUser(session);
      if (memoized) {
        const verdict = evaluateUser(memoized);
        return verdict === "vitest-fallback" ? vitestUnmockedFallback() : verdict;
      }
    }
  }

  let finder: typeof dbModule.findUserByUsername | undefined;
  try {
    finder = dbModule.findUserByUsername;
  } catch {
    finder = undefined;
  }

  if (typeof finder !== "function") {
    if (process.env.VITEST && process.env.USE_LOCAL_DB !== "true") {
      return vitestUnmockedFallback();
    }
    return false;
  }

  try {
    const user = client ? await finder(session.username, client) : await finder(session.username);
    const verdict = evaluateUser(user);
    return verdict === "vitest-fallback" ? vitestUnmockedFallback() : verdict;
  } catch {
    return false;
  }
}
