"use client";

import { createContext, useContext, useEffect, useState, useCallback } from "react";
import type { Role } from "@/lib/roles";
import type { DoctorPermissions } from "@/lib/doctor-permissions";

/**
 * هوية من يستخدم البرنامج الآن.
 *
 * (P2-FIX-1) الجلسة في المتصفح كوكي HttpOnly حصراً — لا توكن في JavaScript:
 *  • الحالة تُقرأ على الخادم في التخطيط الجذري وتُمرَّر هنا (مصدر الحقيقة).
 *  • بعد التحديث أو العودة للتبويب تُستعاد الصلاحيات الحية من الخادم عبر
 *    /api/auth/me المعتمد بالكوكي — لا يُستعاد أي شيء من localStorage.
 */
export interface SessionInfo {
  username: string;
  role: Role | string;
  displayName?: string;
  isOwner?: boolean;
  doctorPartyId?: number | null;
  permissions?: DoctorPermissions | null;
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

interface SessionContextType {
  session: SessionInfo | null;
  setSession: (s: SessionInfo | null) => void;
  refreshSession: () => Promise<void>;
  /** (P2-FIX-1) تبديل الأدوار للمعاينة/التطوير فقط — محذوف من بناء الإنتاج. */
  switchRole: ((role: "admin" | "doctor" | "reception") => void) | null;
  logout: () => Promise<void>;
  ready: boolean;
}

const SessionContext = createContext<SessionContextType>({
  session: null,
  setSession: () => {},
  refreshSession: async () => {},
  switchRole: null,
  logout: async () => {},
  ready: true,
});

export function SessionProvider({ value, children }: {
  value: SessionInfo | null;
  children: React.ReactNode;
}) {
  const [session, setSessionState] = useState<SessionInfo | null>(() => value ?? null);
  const [ready, setReady] = useState(Boolean(value));

  const setSession = useCallback((newSession: SessionInfo | null) => {
    setSessionState(newSession);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/me", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        if (response.status === 401) setSessionState(null);
        return;
      }
      const me = (await response.json()) as {
        username?: string;
        displayName?: string;
        role?: string;
        isOwner?: boolean;
        doctorPartyId?: number | null;
        permissions?: DoctorPermissions | null;
      };
      if (me?.username && me?.role) {
        setSessionState((current) => {
          const next: SessionInfo = {
            username: me.username!,
            displayName: me.displayName,
            role: me.role!,
            isOwner: me.isOwner === true,
            doctorPartyId: me.doctorPartyId ?? null,
            permissions: me.permissions ?? null,
          };
          if (current && JSON.stringify(current) === JSON.stringify(next)) {
            return current;
          }
          return next;
        });
      }
    } catch {
      // Ignore transient network hiccups during background refresh.
    }
  }, []);

  const switchRoleCallback = useCallback((roleKey: "admin" | "doctor" | "reception") => {
    const user = PRESET_USERS[roleKey];
    if (user) setSessionState(user);
  }, []);
  const switchRole = process.env.NODE_ENV === "production" ? null : switchRoleCallback;

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setSessionState(null);
  }, []);

  useEffect(() => {
    try {
      localStorage.removeItem("aqlan_session_token");
      localStorage.removeItem("aqlan_session_user");
    } catch {
      // ignore
    }

    if (value) {
      setSessionState(value);
      setReady(true);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/auth/me", {
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (cancelled) return;
        if (response.ok) {
          const me = (await response.json()) as {
            username?: string;
            displayName?: string;
            role?: string;
            isOwner?: boolean;
            doctorPartyId?: number | null;
            permissions?: DoctorPermissions | null;
          };
          if (me?.username && me?.role) {
            setSessionState({
              username: me.username,
              displayName: me.displayName,
              role: me.role,
              isOwner: me.isOwner === true,
              doctorPartyId: me.doctorPartyId ?? null,
              permissions: me.permissions ?? null,
            });
          } else {
            setSessionState(null);
          }
        } else {
          setSessionState(null);
        }
      } catch {
        if (!cancelled) setSessionState(null);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [value]);

  useEffect(() => {
    if (!session?.username) return;
    const onFocus = () => {
      void refreshSession();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshSession();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [session?.username, refreshSession]);

  return (
    <SessionContext.Provider value={{ session, setSession, refreshSession, switchRole, logout, ready }}>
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
    refreshSession: context.refreshSession,
    switchRole: context.switchRole,
    logout: context.logout,
    ready: context.ready,
  };
}
