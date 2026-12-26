"use client";

import { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import type { Role } from "@/lib/roles";
import type { DoctorPermissions } from "@/lib/doctor-permissions";
import type { ModuleVisibilityKey } from "@/lib/module-visibility";

/**
 * هوية من يستخدم البرنامج الآن.
 *
 * (P2-FIX-1) الجلسة في المتصفح كوكي HttpOnly حصراً — لا توكن في JavaScript:
 *  • الحالة تُقرأ على الخادم في التخطيط الجذري وتُمرَّر هنا (مصدر الحقيقة).
 *  • بعد التحديث (refresh) تُستعاد الحالة من الخادم عبر /api/auth/me المعتمد
 *    بالكوكي — لا يُستعاد أي شيء من localStorage، فالتخزين المحلي ليس مصدر
 *    جلسةٍ ولا دورٍ ولا صلاحيات.
 *  • لا مُمرِّر Authorization تلقائي لطلبات /api/*: طلبات المتصفح كوكيها
 *    يكفيها، وحارس الـmutations يعاملها بمسار CSRF المتصفح كاملًا.
 *  • توكن Bearer يبقى خياراً للتطبيقات الخارجية (native) عبر تدفق صريح
 *    منفصل غير المتصفح — لا يُصدر من دخول المتصفح ولا يُخزَّن في الصفحة.
 */
export interface SessionInfo {
  username: string;
  role: Role | string;
  displayName?: string;
  isOwner?: boolean;
  doctorPartyId?: number | null;
  permissions?: DoctorPermissions | null;
  effectivePermissions?: Record<string, boolean> | null;
  moduleVisibility?: Partial<Record<ModuleVisibilityKey, boolean>> | null;
}

export const PRESET_USERS: Record<string, SessionInfo> = {
  admin: {
    username: "admin",
    role: "admin",
    displayName: "المدير العام (د. عقلان)",
  },
  doctor: {
    username: "doctor",
    role: "doctor",
    displayName: "د. أروى (أخصائي التقويم)",
  },
  reception: {
    username: "reception",
    role: "reception",
    displayName: "استقبال المركز",
  },
};

export interface SessionAccessPatch {
  username?: string;
  displayName?: string;
  role?: string;
  isOwner?: boolean;
  doctorPartyId?: number | null;
  permissions?: DoctorPermissions | null;
  effectivePermissions?: Record<string, boolean> | null;
  moduleVisibility?: Partial<Record<ModuleVisibilityKey, boolean>> | null;
}

interface SessionContextType {
  session: SessionInfo | null;
  setSession: (s: SessionInfo | null) => void;
  applySessionAccess: (patch: SessionAccessPatch, options?: { allowPrincipalChange?: boolean }) => void;
  refreshSession: () => Promise<void>;
  /** (P2-FIX-1) تبديل الأدوار للمعاينة/التطوير فقط — محذوف من بناء الإنتاج. */
  switchRole: ((role: "admin" | "doctor" | "reception") => void) | null;
  logout: () => Promise<void>;
  ready: boolean;
}

const SessionContext = createContext<SessionContextType>({
  session: null,
  setSession: () => {},
  applySessionAccess: () => {},
  refreshSession: async () => {},
  switchRole: null,
  logout: async () => {},
  ready: true,
});

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function sameSessionInfo(a: SessionInfo, b: SessionInfo): boolean {
  return (
    a.username === b.username &&
    a.role === b.role &&
    (a.displayName ?? "") === (b.displayName ?? "") &&
    Boolean(a.isOwner) === Boolean(b.isOwner) &&
    (a.doctorPartyId ?? null) === (b.doctorPartyId ?? null) &&
    canonicalJson(a.permissions ?? null) === canonicalJson(b.permissions ?? null) &&
    canonicalJson(a.effectivePermissions ?? null) === canonicalJson(b.effectivePermissions ?? null) &&
    canonicalJson(a.moduleVisibility ?? null) === canonicalJson(b.moduleVisibility ?? null)
  );
}

export function SessionProvider({ value, children }: {
  value: SessionInfo | null;
  children: React.ReactNode;
}) {
  const [session, setSessionState] = useState<SessionInfo | null>(() => value ?? null);
  const [ready, setReady] = useState(Boolean(value));
  const sessionEpochRef = useRef(0);
  const logoutPendingRef = useRef(false);

  const setSession = useCallback((newSession: SessionInfo | null) => {
    /* الحالة في الذاكرة فقط — لا كتابة توكن ولا جلسة في localStorage.
       (وفيها يُنظَّف أي أثر قديم من نسخ سابقة — انظر التطبيع في التركيب.) */
    sessionEpochRef.current += 1;
    setSessionState(newSession);
  }, []);

  const applySessionAccess = useCallback(
    (patch: SessionAccessPatch, options?: { allowPrincipalChange?: boolean }) => {
      if (!patch || typeof patch !== "object") return;
      setSessionState((current) => {
        if (!options?.allowPrincipalChange) {
          if (!current) return current;
          if (patch.username && patch.username !== current.username) {
            return current;
          }
          if (patch.role && patch.role !== current.role) {
            return current;
          }
        }
        const username = patch.username ?? current?.username;
        const role = patch.role ?? current?.role;
        if (!username || !role) return current;
        const next: SessionInfo = {
          username,
          role,
          displayName: patch.displayName ?? current?.displayName,
          isOwner: patch.isOwner !== undefined ? patch.isOwner === true : current?.isOwner,
          doctorPartyId:
            patch.doctorPartyId !== undefined ? patch.doctorPartyId : current?.doctorPartyId,
          permissions: patch.permissions !== undefined ? patch.permissions : current?.permissions,
          effectivePermissions:
            patch.effectivePermissions !== undefined
              ? patch.effectivePermissions
              : current?.effectivePermissions,
          moduleVisibility:
            patch.moduleVisibility !== undefined
              ? patch.moduleVisibility
              : current?.moduleVisibility,
        };
        if (current && sameSessionInfo(current, next)) {
          return current;
        }
        return next;
      });
    },
    [],
  );

  const refreshSession = useCallback(async () => {
    if (logoutPendingRef.current) return;
    const epoch = ++sessionEpochRef.current;
    try {
      const response = await fetch("/api/auth/me", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (epoch !== sessionEpochRef.current) return;
      if (!response.ok) {
        if (response.status === 401) {
          sessionEpochRef.current += 1;
          setSessionState(null);
        }
        return;
      }
      const me = (await response.json()) as SessionAccessPatch;
      if (epoch !== sessionEpochRef.current) return;
      if (me?.username && me?.role) {
        applySessionAccess(me, { allowPrincipalChange: true });
      }
    } catch {
      // Ignore transient network errors during explicit session refresh.
    }
  }, [applySessionAccess]);

  /* (P2-FIX-1) تبديل الأدوار بلا جلسة خادم أصلًا — بقاؤه في الإنتاج يعني
     قشرةً تعرض شاشات دورٍ لم يوثّق الخادم جلسته. محصور بالتطوير/المعاينة.

     والنداء غير مشروط عمدًا: كان `useCallback` داخل ثلاثيّة، وهو نداء hook
     مشروط. يمرّ اليوم لأن Next يثبّت NODE_ENV في البناء فيصير الشرط ثابتًا —
     أي أن سلامته عرَضٌ لا ضمان، ويسقط لحظة يصير الشرط متغيّرًا. فالمشروط الآن
     **القيمة** لا النداء: الدالّة تُبنى دائمًا، ولا تُسلَّم في الإنتاج. */
  const switchRoleCallback = useCallback((roleKey: "admin" | "doctor" | "reception") => {
    const user = PRESET_USERS[roleKey];
    if (user) {
      sessionEpochRef.current += 1;
      setSessionState(user);
    }
  }, []);
  const switchRole = process.env.NODE_ENV === "production" ? null : switchRoleCallback;

  const logout = useCallback(async () => {
    if (logoutPendingRef.current) throw new Error("إنهاء الجلسة قيد التنفيذ.");
    logoutPendingRef.current = true;
    const epoch = ++sessionEpochRef.current;
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("تعذّر إنهاء الجلسة.");
      if (epoch === sessionEpochRef.current) setSessionState(null);
    } finally {
      logoutPendingRef.current = false;
    }
  }, []);

  useEffect(() => {
    /* تنظيف آثار الجلسة القديمة (P2-FIX-1): أي توكن أو هوية مخزّنة من نسخ
       سابقة يُمحى فوراً — localStorage لا يحمل جلسة بعد اليوم. */
    try {
      localStorage.removeItem("aqlan_session_token");
      localStorage.removeItem("aqlan_session_user");
    } catch {
      // ignore
    }

    if (value) {
      sessionEpochRef.current += 1;
      setSessionState(value);
      setReady(true);
      return;
    }

    /* الاستعادة بعد التحديث من الخادم حصراً — /api/auth/me يعتمد كوكي
       HttpOnly ولا يُصدَّق أي شيء كتبه العميل في تخزينه المحلي. */
    const epoch = ++sessionEpochRef.current;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/auth/me", { headers: { Accept: "application/json" } });
        if (cancelled || epoch !== sessionEpochRef.current) return;
        if (response.ok) {
          const me = (await response.json()) as {
            username?: string;
            displayName?: string;
            role?: string;
            isOwner?: boolean;
            doctorPartyId?: number | null;
            permissions?: DoctorPermissions | null;
            effectivePermissions?: Record<string, boolean> | null;
            moduleVisibility?: Partial<Record<ModuleVisibilityKey, boolean>> | null;
          };
          if (cancelled || epoch !== sessionEpochRef.current) return;
          if (me?.username && me?.role) {
            setSessionState({
              username: me.username,
              displayName: me.displayName,
              role: me.role,
              ...(me.isOwner !== undefined ? { isOwner: me.isOwner === true } : {}),
              ...(me.doctorPartyId !== undefined ? { doctorPartyId: me.doctorPartyId } : {}),
              permissions: me.permissions ?? null,
              ...(me.effectivePermissions !== undefined ? { effectivePermissions: me.effectivePermissions } : {}),
              ...(me.moduleVisibility !== undefined ? { moduleVisibility: me.moduleVisibility } : {}),
            });
          } else {
            setSessionState(null);
          }
        } else {
          setSessionState(null);
        }
      } catch {
        if (!cancelled && epoch === sessionEpochRef.current) setSessionState(null);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [value]);

  return (
    <SessionContext.Provider value={{ session, setSession, applySessionAccess, refreshSession, switchRole, logout, ready }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionInfo | null {
  const context = useContext(SessionContext);
  return context.session;
}

export function useSessionActions() {
  const context = useContext(SessionContext);
  return {
    session: context.session,
    setSession: context.setSession,
    applySessionAccess: context.applySessionAccess,
    refreshSession: context.refreshSession,
    switchRole: context.switchRole,
    logout: context.logout,
    ready: context.ready,
  };
}
