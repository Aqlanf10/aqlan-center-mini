"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useClinicName } from "./SettingsProvider";
import { useSessionActions, type SessionAccessPatch } from "./SessionProvider";
import { STAFF_ACCESS_SYNC_CHANNEL } from "@/lib/staff-access-sync";
import { canHandleMoney, canUseAiChat, ROLE_LABEL, type Role } from "@/lib/roles";
import { Icon, Logo, type IconName } from "./Icon";
import LoginPage from "@/app/login/page";
import { GlobalSearchModal } from "./GlobalSearchModal";
import { QuickAppointmentModal } from "./QuickAppointmentModal";
import { QuickPatientModal } from "./QuickPatientModal";
import { ShortcutsHelpModal } from "./ShortcutsHelpModal";
import { AiStaffChatModal } from "./AiStaffChatModal";
import { playNewMessageChime, playUrgentChime } from "./Chat";
import { isGatedRole } from "@/lib/role-routes";
import { roleCan } from "@/lib/settings-permissions";
import {
  isModuleVisibleInNav,
  isNavHrefVisible,
  MODULE_VISIBILITY_SPEC_MAP,
  type ModuleVisibilityKey,
  type NavAccessContext,
} from "@/lib/module-visibility";

/**
 * قشرة البرنامج — تنقّل واحد لكل الشاشات مع شريط علوي ذكي وإجراءات سريعة عالمية.
 */

interface NavItem {
  href: string;
  label: string;
  mobileLabel?: string;
  icon: IconName;
  moduleKey: ModuleVisibilityKey;
  needs?: "settings";
  badge?: "requests" | "lab" | "messages";
}

const NAV: NavItem[] = [
  { href: "/", label: "اليوم", icon: "tooth", moduleKey: "today" },
  { href: "/appointments", label: "المواعيد", icon: "calendar", moduleKey: "appointments" },
  { href: "/patients", label: "المرضى", icon: "user", moduleKey: "patients" },
  /* (REF-2) عملي السريري: للأطباء، وللمدير/المالك متى ارتبط بحساب طبيب نشط. */
  { href: "/my-work", label: "عملي السريري", icon: "inbox", moduleKey: "today" },
  /* (HR-1/HR-2) الموارد البشرية والمهام: ملفات الطاقم (المدير) والمهام (المدير والاستقبال
     والطبيب — مهامي ومهام الفريق). الأدوار المقيّدة عند الباب لا يرونها ولا يصلون إليها. */
  { href: "/hr", label: "الموارد البشرية والمهام", mobileLabel: "الموظفون", icon: "briefcase", moduleKey: "hr" },
  { href: "/ortho", label: "متابعة التقويم", icon: "tooth", moduleKey: "ortho" },
  { href: "/messages", label: "الرسائل", icon: "chat", moduleKey: "messages", badge: "messages" },
  { href: "/finance", label: "المالية", icon: "wallet", moduleKey: "finance" },
  /* مستحقاتي (صلاحيات الوكيل المساعد): بوابة الطبيب إلى عمولاته الشخصية —
     يراها الأطباء وحدهم، والشاشة نفسها تحجب مالية المركز ما لم يصرّح المدير. */
  { href: "/finance/commissions", label: "مستحقاتي", icon: "wallet", moduleKey: "finance" },
  { href: "/lab", label: "المختبر", icon: "flask", moduleKey: "lab", badge: "lab" },
  { href: "/inventory", label: "المخزون", icon: "box", moduleKey: "inventory" },
  { href: "/waiting-list", label: "قائمة الانتظار", icon: "inbox", moduleKey: "waiting_list" },
  { href: "/recall", label: "المتابعة", icon: "phone", moduleKey: "recall" },
  { href: "/requests", label: "الطلبات", icon: "inbox", moduleKey: "requests", badge: "requests" },
  { href: "/reports", label: "التقارير", icon: "chart", moduleKey: "reports" },
  { href: "/executive", label: "القيادة", icon: "crown", moduleKey: "reports" },
  { href: "/settings", label: "الإعدادات", icon: "settings", moduleKey: "settings", needs: "settings" },
];

/**
 * الشاشات التي لا قشرة لها: عامة، أو تُعرض على تلفاز، أو قبل الدخول، أو تُطبع.
 */
const BARE_PATHS = ["/login", "/setup", "/display", "/book", "/print", "/portal", "/checkin"];

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * ربط مسارات التطبيق بمفتاح الوحدة في `moduleVisibility` لفرض الإخفاء المركزي الفوري.
 * مسارات الدخول/الحساب/البوابة/الطباعة و`/settings/owner-setup` مستقلة.
 * إخفاء واجهة الوحدة لا يغيّر حراسة عمليات الخادم المفردة.
 */
function routeModuleKeyForPath(pathname: string, role?: string): ModuleVisibilityKey | null {
  const path = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");
  if (
    matchesPrefix(path, "/login") ||
    matchesPrefix(path, "/setup") ||
    matchesPrefix(path, "/account") ||
    matchesPrefix(path, "/portal") ||
    matchesPrefix(path, "/book") ||
    matchesPrefix(path, "/checkin") ||
    matchesPrefix(path, "/display") ||
    matchesPrefix(path, "/print") ||
    matchesPrefix(path, "/settings/owner-setup")
  ) {
    return null;
  }
  if (matchesPrefix(path, "/settings")) return "settings";
  // Supplier finance is an accountant finance reference; the stock module
  // itself remains outside that role.
  if (role === "accountant" && matchesPrefix(path, "/inventory/suppliers")) return "finance";
  if (matchesPrefix(path, "/inventory")) return "inventory";
  if (matchesPrefix(path, "/hr")) return "hr";
  if (matchesPrefix(path, "/lab")) return "lab";
  if (matchesPrefix(path, "/appointments")) return "appointments";
  if (matchesPrefix(path, "/ortho") || matchesPrefix(path, "/ceph")) return "ortho";
  if (matchesPrefix(path, "/messages")) return "messages";
  if (matchesPrefix(path, "/finance")) return "finance";
  if (matchesPrefix(path, "/waiting-list")) return "waiting_list";
  if (matchesPrefix(path, "/recall")) return "recall";
  if (matchesPrefix(path, "/requests")) return "requests";
  if (matchesPrefix(path, "/reports") || matchesPrefix(path, "/report") || matchesPrefix(path, "/executive")) {
    return "reports";
  }
  if (path === "/" || matchesPrefix(path, "/my-work")) return "today";
  if (matchesPrefix(path, "/patients")) return "patients";
  return null;
}

export function AppShell({ children, clinicTimeZone }: { children: React.ReactNode; clinicTimeZone: string }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const clinicName = useClinicName();
  const { session, applySessionAccess, setSession, logout } = useSessionActions();

  const restricted = isGatedRole(session?.role);
  const navCtx: NavAccessContext = useMemo(
    () => ({
      role: session?.role,
      isOwner: session?.isOwner,
      doctorPartyId: session?.doctorPartyId,
      effectivePermissions: session?.effectivePermissions,
      financeAccess: session?.permissions?.financeAccess,
      moduleVisibility: session?.moduleVisibility,
      legacyPermissions: (session?.permissions ?? null) as Record<string, unknown> | null,
    }),
    [session],
  );
  const nav = useMemo(
    () =>
      NAV.filter((item) => {
        if (item.needs === "settings" && !roleCan(session?.role, "settings.view")) return false;
        return isNavHrefVisible(item.href, item.moduleKey, navCtx);
      }),
    [navCtx, session?.role],
  );

  const canPerm = useCallback(
    (key: string, fallback = true) => {
      if (session?.isOwner === true && session.role === "admin") return true;
      if (session?.effectivePermissions && typeof session.effectivePermissions[key] === "boolean") {
        return session.effectivePermissions[key];
      }
      const legacy = session?.permissions as Record<string, unknown> | null | undefined;
      if (legacy && typeof legacy[key] === "boolean") return legacy[key] as boolean;
      return fallback;
    },
    [session],
  );

  const isVerifiedOwner = session?.isOwner === true && session?.role === "admin";
  const patientsModuleVisible = isNavHrefVisible("/patients", "patients", navCtx);
  const appointmentsModuleVisible = isNavHrefVisible("/appointments", "appointments", navCtx);
  const messagesModuleVisible = !restricted && isModuleVisibleInNav("messages", navCtx);
  const requestsModuleVisible = !restricted && isModuleVisibleInNav("requests", navCtx);
  const labModuleVisible = !restricted && isModuleVisibleInNav("lab", navCtx);
  const canShowDisplayLink =
    !restricted &&
    (isModuleVisibleInNav("today", navCtx) || isModuleVisibleInNav("waiting_list", navCtx));
  const canShowBookLink =
    !restricted &&
    (isModuleVisibleInNav("appointments", navCtx) || isModuleVisibleInNav("requests", navCtx));
  const canQuickSearch = !restricted && patientsModuleVisible && canPerm("canViewPatients", true);
  const canQuickAppointment = !restricted && appointmentsModuleVisible && canPerm("canCreateAppointments", true);
  const canQuickPatient = !restricted && patientsModuleVisible && canPerm("canAddPatient", true);
  const canQuickFinance = !restricted && canHandleMoney(session?.role) && isNavHrefVisible("/finance", "finance", navCtx);
  const canQuickLab = !restricted && isNavHrefVisible("/lab", "lab", navCtx) && canPerm("canCreateLabOrders", true);
  const canBadgeRequests = requestsModuleVisible && canPerm("canViewAppointments", true);
  const canBadgeLab = labModuleVisible && canPerm("canViewLabOrders", true);
  const canBadgeMessages = messagesModuleVisible;

  const [badges, setBadges] = useState<{ requests: number; lab: number; messages: number; urgentMessages: number }>({
    requests: 0, lab: 0, messages: 0, urgentMessages: 0,
  });
  const prevMessagesBadgeRef = useRef<number | null>(null);
  const prevUrgentBadgeRef = useRef<number | null>(null);
  // إخفاء البانر الأحمر: يبقى مخفيًا ما دام صاحبه عارفًا به، ويعود مسلّحًا
  // متى نزل العدد إلى الصفر — أي فتح أحدهم الرسائل فقرأ العاجلة — ثم وردت
  // عاجلة جديدة. مقاطعة من يعرف لا تنبيه، والمعلومة الجديدة تستحق الصراخ.
  const [urgentDismissed, setUrgentDismissed] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState(false);
  const [quickMenuOpen, setQuickMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // نوافذ الإجراءات السريعة العالمية
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [appointmentModalOpen, setAppointmentModalOpen] = useState(false);
  const [appointmentModalPending, setAppointmentModalPending] = useState(false);
  const [patientModalOpen, setPatientModalOpen] = useState(false);
  const [aiChatOpen, setAiChatOpen] = useState(false);

  const hasAiChat =
    session?.role === "admin"
      ? session.isOwner === true || session.effectivePermissions?.canUseAiChat !== false
      : canUseAiChat(session?.role, session?.effectivePermissions ?? session?.permissions);

  // ساعة وتاريخ لحظي
  const [clock, setClock] = useState({ date: "", time: "" });

  const bare = BARE_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));

  const lastAccessSyncRef = useRef<number>(0);
  const syncEpochRef = useRef<number>(0);
  const activeSyncControllerRef = useRef<AbortController | null>(null);
  const activePrincipalRef = useRef<string | null>(
    session ? `${session.username}::${session.role}` : null,
  );

  const loadBadges = useCallback(async () => {
    const expectedPrincipal = activePrincipalRef.current;
    if (!canBadgeRequests && !canBadgeLab && !canBadgeMessages) {
      prevMessagesBadgeRef.current = null;
      prevUrgentBadgeRef.current = null;
      setBadges({ requests: 0, lab: 0, messages: 0, urgentMessages: 0 });
      return;
    }
    try {
      const [requests, lab, messages] = await Promise.all([
        canBadgeRequests ? fetch("/api/booking-requests?status=new", { cache: "no-store" }) : Promise.resolve(null),
        canBadgeLab ? fetch("/api/lab?summary=1", { cache: "no-store" }) : Promise.resolve(null),
        canBadgeMessages ? fetch("/api/messages?unread=1", { cache: "no-store" }) : Promise.resolve(null),
      ]);
      if (!expectedPrincipal || activePrincipalRef.current !== expectedPrincipal) return;
      const next = { requests: 0, lab: 0, messages: 0, urgentMessages: 0 };
      if (requests?.ok) next.requests = ((await requests.json()) as unknown[]).length;
      if (lab?.ok) next.lab = Number(((await lab.json()) as { late?: number }).late ?? 0);
      if (canBadgeMessages && messages?.ok) {
        const payload = (await messages.json()) as {
          unread?: number;
          urgent?: number;
        };
        if (activePrincipalRef.current !== expectedPrincipal) return;
        next.messages = Number(payload.unread ?? 0);
        next.urgentMessages = Number(payload.urgent ?? 0);
      }
      // نغمة الرسالة الجديدة: عند ارتفاع غير المقروء فقط لا عند أول تحميل — فمن
      // يفتح البرنامج على رسائل قديمة لا يُفاجأ بنغمة، ومن تصله رسالة وهو في
      // شاشةٍ أخرى يسمعها. والرسالة العاجلة لها نغمة الاستغاثة — ثلاث دقّات
      // عالية لا نقرتين مهذبتين.
      if (canBadgeMessages) {
        const prev = prevMessagesBadgeRef.current;
        const prevUrgent = prevUrgentBadgeRef.current;
        if (prevUrgent !== null && next.urgentMessages > prevUrgent) {
          playUrgentChime();
        } else if (prev !== null && next.messages > prev) {
          playNewMessageChime();
        }
        prevMessagesBadgeRef.current = next.messages;
        prevUrgentBadgeRef.current = next.urgentMessages;
      } else {
        prevMessagesBadgeRef.current = null;
        prevUrgentBadgeRef.current = null;
      }
      setBadges(next);
    } catch {
      // العدّادات تبقى على آخر قيمة
    }
  }, [canBadgeRequests, canBadgeLab, canBadgeMessages]);

  const syncLiveAccess = useCallback(
    async (force = false) => {
      if (bare || !session) return;
      const expectedPrincipal = `${session.username}::${session.role}`;
      if (activePrincipalRef.current !== expectedPrincipal) return;
      // One current request per principal. A 5s response on a slow connection
      // must be allowed to complete even if the 4s poll fires in between.
      // Explicit changes still appear via the next poll; server gates are live.
      if (activeSyncControllerRef.current) return;
      const now = Date.now();
      if (!force && now - lastAccessSyncRef.current < 1_200) return;
      lastAccessSyncRef.current = now;
      const epoch = ++syncEpochRef.current;
      const controller = new AbortController();
      activeSyncControllerRef.current = controller;
      const isCurrent = () =>
        epoch === syncEpochRef.current && activePrincipalRef.current === expectedPrincipal;
      try {
        const useMessages = !restricted && messagesModuleVisible;
        const response = await fetch(useMessages ? "/api/messages?unread=1" : "/api/auth/me", {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        if (response.status === 401) {
          // Never send logout for a stale request (that could invalidate a
          // newer principal). The server has already rejected this session.
          setSession(null);
          return;
        }
        if (!response.ok) return;
        if (!useMessages) {
          const me = (await response.json()) as SessionAccessPatch;
          if (isCurrent() && me?.username && me?.role) applySessionAccess(me);
          return;
        }
        const payload = (await response.json()) as {
          unread?: number;
          urgent?: number;
          sessionAccess?: SessionAccessPatch;
        };
        if (!isCurrent()) return;
        if (payload.sessionAccess) {
          applySessionAccess(payload.sessionAccess);
        }
        if (typeof payload.unread === "number" || typeof payload.urgent === "number") {
          const nextMessages = Number(payload.unread ?? 0);
          const nextUrgent = Number(payload.urgent ?? 0);
          setBadges((prev) =>
            prev.messages === nextMessages && prev.urgentMessages === nextUrgent
              ? prev
              : { ...prev, messages: nextMessages, urgentMessages: nextUrgent },
          );
        }
      } catch {
        // Ignore transient or aborted polling failures.
      } finally {
        if (activeSyncControllerRef.current === controller) activeSyncControllerRef.current = null;
      }
    },
    [bare, session, restricted, messagesModuleVisible, applySessionAccess, setSession],
  );

  // تاريخ المركز وساعته من توقيت الخادم المحسوم، لا من توقيت جهاز المشاهد.
  useEffect(() => {
    const updateTime = () => {
      const d = new Date();
      const options: Intl.DateTimeFormatOptions = {
        timeZone: clinicTimeZone,
        weekday: "short",
        month: "short",
        day: "numeric",
      };
      setClock({
        date: d.toLocaleDateString("ar-YE", options),
        time: d.toLocaleTimeString("ar-YE", { timeZone: clinicTimeZone, hour: "2-digit", minute: "2-digit", hour12: true }),
      });
    };
    updateTime();
    const interval = setInterval(updateTime, 30_000);
    return () => clearInterval(interval);
  }, [clinicTimeZone]);

  useEffect(() => {
    const nextPrincipal = session ? `${session.username}::${session.role}` : null;
    if (activePrincipalRef.current !== nextPrincipal) {
      activePrincipalRef.current = nextPrincipal;
      syncEpochRef.current += 1;
      activeSyncControllerRef.current?.abort();
      activeSyncControllerRef.current = null;
      prevMessagesBadgeRef.current = null;
      prevUrgentBadgeRef.current = null;
      if (!bare && session) {
        void syncLiveAccess(true);
      }
    }
  }, [bare, session, syncLiveAccess]);

  // إغلاق القوائم ومزامنة الجلسة الحية عند الانتقال بين الصفحات
  const mountedPathRef = useRef(pathname);
  useEffect(() => {
    setMoreOpen(false);
    setQuickMenuOpen(false);
    if (mountedPathRef.current !== pathname) {
      mountedPathRef.current = pathname;
      if (!bare && session) void syncLiveAccess(true);
    }
  }, [pathname, bare, session, syncLiveAccess]);

  useEffect(() => () => {
    syncEpochRef.current += 1;
    activeSyncControllerRef.current?.abort();
    activeSyncControllerRef.current = null;
  }, []);

  // مزامنة تلقائية حيّة للصلاحيات وإظهار الوحدات في الجلسة المفتوحة دون إعادة تحميل أو تنقل
  useEffect(() => {
    if (bare || !session) return;
    const onFocus = () => {
      void syncLiveAccess(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void syncLiveAccess(false);
      }
    };
    const poll = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void syncLiveAccess(true);
      }
    }, 4_000);

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(STAFF_ACCESS_SYNC_CHANNEL);
        channel.onmessage = () => {
          void syncLiveAccess(true);
        };
      }
    } catch {
      channel = null;
    }

    const onSyncEvent = () => {
      void syncLiveAccess(true);
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener(STAFF_ACCESS_SYNC_CHANNEL, onSyncEvent);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(STAFF_ACCESS_SYNC_CHANNEL, onSyncEvent);
      document.removeEventListener("visibilitychange", onVisibility);
      try {
        channel?.close();
      } catch {
        // Ignore close errors
      }
    };
  }, [bare, session, syncLiveAccess]);

  // مستمع اختصارات لوحة المفاتيح السريعة العالمية
  useEffect(() => {
    // (P2-1) الكاشير والمحاسب بلا مواعيد ولا ملفات مرضى — فلا اختصارات إليها.
    if (bare || !session || restricted) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      // ⌘K أو Ctrl+K للبحث السريع
      if (canQuickSearch && (e.metaKey || e.ctrlKey) && (e.key === "k" || e.key === "K")) {
        e.preventDefault();
        setSearchModalOpen((prev) => !prev);
      }
      // Alt+N لموعد جديد
      if (canQuickAppointment && e.altKey && (e.key === "n" || e.key === "N" || e.key === "ى")) {
        e.preventDefault();
        setAppointmentModalOpen(true);
      }
      // Alt+P لمريض جديد
      if (canQuickPatient && e.altKey && (e.key === "p" || e.key === "P" || e.key === "ح")) {
        e.preventDefault();
        setPatientModalOpen(true);
      }
      // ? دليل الاختصارات — ما دام المؤشر خارج حقل كتابة
      if (e.key === "?" || (e.shiftKey && e.key === "؟")) {
        const target = e.target as HTMLElement | null;
        const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA"
          || target?.isContentEditable;
        if (!typing) {
          e.preventDefault();
          setShortcutsOpen(true);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [bare, session, restricted, canQuickSearch, canQuickAppointment, canQuickPatient]);

  useEffect(() => {
    // (P2-1) عدّادات الطلبات والمختبر والرسائل خارج حدود الكاشير والمحاسب.
    if (bare || !session || restricted) return;
    void loadBadges();
    const timer = setInterval(() => { void loadBadges(); }, 60_000);
    return () => clearInterval(timer);
  }, [bare, session, restricted, loadBadges]);

  // عودة سلاح البانر: نزول العاجلة إلى الصفر يعني أن أحدهم فتحها وقرأها.
  useEffect(() => {
    if (badges.urgentMessages === 0 && urgentDismissed) setUrgentDismissed(false);
  }, [badges.urgentMessages, urgentDismissed]);

  useEffect(() => {
    if (!canQuickAppointment && appointmentModalOpen && !appointmentModalPending) {
      setAppointmentModalOpen(false);
    }
  }, [canQuickAppointment, appointmentModalOpen, appointmentModalPending]);

  useEffect(() => {
    if (!canQuickPatient && patientModalOpen) {
      setPatientModalOpen(false);
    }
  }, [canQuickPatient, patientModalOpen]);

  useEffect(() => {
    if (!canQuickSearch && searchModalOpen) {
      setSearchModalOpen(false);
    }
  }, [canQuickSearch, searchModalOpen]);

  const showUrgentBanner = messagesModuleVisible && badges.urgentMessages > 0 && !urgentDismissed;

  if (bare) return <>{children}</>;

  if (!session) {
    return <LoginPage />;
  }

  const routeModuleKey = routeModuleKeyForPath(pathname, session.role);
  const specializedSettingsGrant: Record<string, string> = {
    "/settings/users": "canManageUsers",
    "/settings/audit": "canViewAudit",
    "/settings/history": "canViewAudit",
    "/settings/finance-expenses": "canEditFinanceSettings",
    "/settings/material-rates": "canEditFinanceSettings",
    "/settings/laboratories": "canManageLabDirectory",
    "/settings/lab-services": "canManageLabServices",
    "/settings/lab-pricing": "canManageLabPricing",
    "/settings/export": "canExportData",
    "/settings/import": "canEditOperationalSettings",
    "/settings/service-materials": "canEditOperationalSettings",
    "/settings/ai": "canEditOperationalSettings",
    "/settings/messaging": "canEditOperationalSettings",
    "/settings/ortho-privacy": "canEditOperationalSettings",
    "/settings/patient-portal": "canEditOperationalSettings",
  };
  const settingsRoute = pathname.replace(/\/+$/, "");
  const settingsGrant = specializedSettingsGrant[settingsRoute];
  const specializedSettingsBlocked =
    (settingsRoute === "/settings/reset" && !isVerifiedOwner) ||
    (Boolean(settingsGrant) && (session.role !== "admin" || !canPerm(settingsGrant, true)));
  const routeBlocked =
    !isVerifiedOwner &&
    routeModuleKey !== null &&
    (specializedSettingsBlocked || session.moduleVisibility?.[routeModuleKey] === false ||
      ((routeModuleKey === "settings" || routeModuleKey === "messages" || routeModuleKey === "today") &&
        !isModuleVisibleInNav(routeModuleKey, navCtx)));
  const blockedModuleLabel = routeModuleKey ? MODULE_VISIBILITY_SPEC_MAP[routeModuleKey].labelAr : "هذه الوحدة";
  const fallbackHomeHref = nav.find((item) => routeModuleKeyForPath(item.href, session.role) !== routeModuleKey)?.href ?? "/account";

  const signOut = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError(false);
    try { await logout(); router.replace("/login"); }
    catch { setLogoutError(true); }
    finally { setLogoutBusy(false); }
  };

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);

  const restActive = nav.slice(4).some((item) => isActive(item.href));

  return (
    <div className="min-h-full lg:flex print:block">
      {/* القائمة الجانبية للشاشات الكبيرة — تختفي في الطباعة: ورقة التقرير
          تحمل ترويسة المركز، لا قائمة تنقّل البرنامج. */}
      <aside className="hidden w-60 shrink-0 border-l border-slate-200 bg-white lg:flex lg:flex-col print:hidden">
        <div className="flex items-start gap-2.5 border-b border-slate-100 p-4">
          <Logo className="mt-0.5 h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <p className="text-[13px] font-bold leading-tight text-navy-900">{clinicName}</p>
            <p className="mt-0.5 text-[10px] font-semibold text-slate-600">نظام إدارة المركز الطبي</p>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 p-3">
          {nav.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={isActive(item.href) ? "page" : undefined}
              className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${
                isActive(item.href)
                  ? "bg-navy-900 text-white shadow-card"
                  : "text-slate-600 hover:bg-navy-50 hover:text-navy-900"
              }`}
            >
              <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
              <span className="flex-1">{item.label}</span>
              <Badge item={item} badges={badges} />
            </a>
          ))}
        </nav>
        {(canShowDisplayLink || canShowBookLink) && (
          <div className="space-y-0.5 border-t border-slate-100 p-3">
            {canShowDisplayLink && (
              <a href="/display" target="_blank" rel="noopener"
                className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50">
                <Icon name="screen" className="h-4 w-4 shrink-0" /> شاشة الصالة
              </a>
            )}
            {canShowBookLink && (
              <a href="/book" target="_blank" rel="noopener"
                className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-500 hover:bg-slate-50">
                <Icon name="link" className="h-4 w-4 shrink-0" /> صفحة حجز المرضى
              </a>
            )}
          </div>
        )}

        {session ? (
          <div className="border-t border-slate-100 p-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-navy-100 text-[11px] font-bold text-navy-800">
                {session.username.slice(0, 2)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-bold text-navy-900">{session.displayName || session.username}</p>
                <p data-testid="shell-account-role" className="text-[10px] font-semibold text-slate-600">
                  {isVerifiedOwner ? "المالك" : (ROLE_LABEL[session.role as Role] ?? session.role)}
                </p>
              </div>
              <a href="/account" aria-label="حسابي — تغيير كلمة المرور"
                className="shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700" title="حسابي — تغيير كلمة المرور">
                <Icon name="user" className="h-4 w-4" />
              </a>
              <button type="button" onClick={signOut} disabled={logoutBusy} aria-label="شاشة الدخول"
                className="shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700" title="تبديل الحساب / تسجيل الدخول">
                <Icon name="logout" className="h-4 w-4" />
              </button>
            </div>
          </div>
        ) : null}
      </aside>

      <div className="flex-1 pb-20 lg:pb-0 flex flex-col min-w-0 print:block print:pb-0">
        {logoutError && <div role="alert" className="border-b border-danger-200 bg-danger-50 px-4 py-2 text-danger-700">تعذّر إنهاء الجلسة. أعد المحاولة عند عودة الاتصال.</div>}
        {/* بانر الرسائل العاجلة — ألم مريض لا ينتظر دور الشارة */}
        {showUrgentBanner && (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2.5 border-b border-danger-700 bg-danger-600 px-4 py-2 text-white sm:gap-3 print:hidden"
          >
            <span className="relative flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/50 opacity-75" />
              <Icon name="alert" className="relative h-4 w-4" />
            </span>
            <p className="min-w-0 flex-1 text-xs font-black sm:text-sm">
              رسالة عاجلة من مريض تنتظر الرد — عدد الرسائل العاجلة غير المقروءة: {badges.urgentMessages}
            </p>
            <a
              href="/messages"
              className="shrink-0 rounded-xl bg-white px-3.5 py-1.5 text-xs font-black text-danger-700 transition-colors hover:bg-danger-50"
            >
              فتح الرسائل
            </a>
            <button
              type="button"
              onClick={() => setUrgentDismissed(true)}
              aria-label="إخفاء التنبيه"
              className="shrink-0 rounded-xl p-1.5 text-white/80 transition-colors hover:bg-danger-700 hover:text-white"
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </div>
        )}
        {/* شريط علوي موحد للشاشات الكبيرة (Desktop & Tablet Header Bar) */}
        <header className="hidden print:hidden lg:flex items-center justify-between gap-4 border-b border-slate-200 bg-white/80 px-6 py-2.5 backdrop-blur-md sticky top-0 z-30">
          {/* زر البحث الفوري الشامل */}
          {!canQuickSearch ? <span /> : (
          <button
            type="button"
            onClick={() => setSearchModalOpen(true)}
            className="flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3.5 py-1.5 text-xs text-slate-500 hover:border-navy-300 hover:bg-white hover:text-navy-900 transition-all w-80 max-w-sm"
          >
            <Icon name="search" className="h-4 w-4 text-slate-600" />
            <span className="flex-1 text-right font-medium">بحث عن مريض أو شاشة...</span>
            <kbd className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-600 shadow-2xs">
              ⌘K
            </kbd>
          </button>
          )}

          {/* الوقت والإجراء السريع وحالة الحساب */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="دليل اختصارات لوحة المفاتيح"
              title="دليل الاختصارات (?)"
              className="flex items-center rounded-xl border border-slate-200 bg-slate-50/80 px-2.5 py-1.5 text-xs font-bold text-slate-500 transition-colors hover:border-navy-300 hover:bg-white hover:text-navy-900"
            >
              <kbd className="font-mono text-[10px] font-black">?</kbd>
            </button>
            {clock.date && (
              <div className="flex items-center gap-1.5 rounded-xl bg-slate-50 border border-slate-100 px-3 py-1 text-xs font-bold text-slate-600">
                <Icon name="clock" className="h-3.5 w-3.5 text-slate-600" />
                <span>{clock.date}</span>
                <span className="text-slate-300">·</span>
                <span className="text-navy-900">{clock.time}</span>
              </div>
            )}

            {/* زر المساعد الذكي للعيادة (للمصرح لهم) */}
            {hasAiChat && (
              <button
                type="button"
                onClick={() => setAiChatOpen(true)}
                aria-label="المساعد الذكي للعيادة"
                title="المساعد الذكي لطاقم المركز (AI Assistant)"
                className="flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-1.5 text-xs font-black text-indigo-950 shadow-2xs hover:border-indigo-400 hover:bg-indigo-100 transition-all"
              >
                <span className="text-sm">🤖</span>
                <span className="hidden sm:inline">المساعد الذكي</span>
              </button>
            )}

            {/* قائمة الإجراءات السريعة المنسدلة */}
            {!restricted && (hasAiChat || canQuickAppointment || canQuickPatient || canQuickFinance || canQuickLab) && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setQuickMenuOpen((prev) => !prev)}
                className="flex items-center gap-1.5 rounded-xl bg-brand-orange px-3.5 py-1.5 text-xs font-black text-navy-950 shadow-xs hover:bg-orange-600 transition-colors"
              >
                <Icon name="plus" className="h-3.5 w-3.5" />
                <span>إجراء سريع</span>
              </button>

              {quickMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setQuickMenuOpen(false)}
                  />
                  <div className="absolute left-0 mt-2 w-56 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl z-50 animate-in fade-in zoom-in-95 duration-100">
                    {hasAiChat && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickMenuOpen(false);
                          setAiChatOpen(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-right text-xs font-bold text-indigo-950 hover:bg-indigo-50"
                      >
                        <span className="text-base">🤖</span>
                        <span>استشارة المساعد الذكي</span>
                      </button>
                    )}
                    {canQuickAppointment && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setAppointmentModalOpen(true);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-right text-xs font-bold text-slate-700 hover:bg-navy-50 hover:text-navy-900"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-navy-700">📅</span>
                        <span>حجز موعد سريع</span>
                      </div>
                      <kbd className="text-[10px] text-slate-600 font-mono">Alt+N</kbd>
                    </button>
                    )}
                    {canQuickPatient && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        setPatientModalOpen(true);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-right text-xs font-bold text-slate-700 hover:bg-orange-50 hover:text-orange-900"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-orange-600">👤</span>
                        <span>تسجيل مريض جديد</span>
                      </div>
                      <kbd className="text-[10px] text-slate-600 font-mono">Alt+P</kbd>
                    </button>
                    )}
                    {canQuickFinance && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickMenuOpen(false);
                          router.push("/finance");
                        }}
                        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-right text-xs font-bold text-slate-700 hover:bg-emerald-50 hover:text-emerald-900"
                      >
                        <span>🧾</span>
                        <span>تسجيل سند مالي / قبض</span>
                      </button>
                    )}
                    {canQuickLab && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuickMenuOpen(false);
                        router.push("/lab");
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-right text-xs font-bold text-slate-700 hover:bg-purple-50 hover:text-purple-900"
                    >
                      <span>🧪</span>
                      <span>طلب معمل وتركيبات</span>
                    </button>
                    )}
                  </div>
                </>
              )}
            </div>
            )}
          </div>
        </header>

        {/* شريط الهاتف */}
        <div className="flex items-center gap-2.5 border-b border-slate-200 bg-white px-3 py-2 lg:hidden print:hidden sticky top-0 z-30">
          <Logo className="h-7 w-7 shrink-0" />
          <span className="line-clamp-2 flex-1 text-[11px] font-bold leading-tight text-navy-900">
            {clinicName}
          </span>
          {hasAiChat && (
            <button
              onClick={() => setAiChatOpen(true)}
              aria-label="المساعد الذكي"
              title="المساعد الذكي للعيادة"
              className="shrink-0 rounded-lg p-1.5 text-indigo-700 hover:bg-indigo-50"
            >
              <span className="text-base">🤖</span>
            </button>
          )}
          {canQuickSearch && (
          <button
            onClick={() => setSearchModalOpen(true)}
            aria-label="بحث سريع"
            className="shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          >
            <Icon name="search" className="h-4 w-4" />
          </button>
          )}
          <button
            onClick={signOut}
            disabled={logoutBusy}
            aria-label="خروج"
            className="shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
          >
            <Icon name="logout" className="h-4 w-4" />
          </button>
        </div>

        <main className="flex-1">
          {routeBlocked ? (
            <div
              dir="rtl"
              data-testid="module-visibility-blocked"
              className="mx-auto max-w-xl p-6 pt-12"
            >
              <section className="rounded-2xl border border-amber-200 bg-white p-6 text-right shadow-sm">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                    <Icon name="alert" className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <h1 className="text-base font-black text-navy-900">
                      وحدة «{blockedModuleLabel}» غير متاحة لهذا الحساب
                    </h1>
                    <p className="text-xs leading-relaxed text-slate-600">
                      تم إخفاء هذه الوحدة أو تقييد الوصول إليها من إدارة المركز. عند الحاجة لإعادة تفعيلها يرجى مراجعة مالك النظام.
                    </p>
                    <div className="pt-2">
                      <a
                        href={fallbackHomeHref}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-navy-900 px-4 py-2 text-xs font-bold text-white hover:bg-navy-800"
                      >
                        العودة إلى الشاشة الرئيسية
                      </a>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : (
            children
          )}
        </main>
      </div>

      {/* النوافذ العائمة العالمية */}
      <GlobalSearchModal
        isOpen={searchModalOpen && canQuickSearch}
        onClose={() => setSearchModalOpen(false)}
        onOpenNewAppointment={canQuickAppointment ? () => setAppointmentModalOpen(true) : undefined}
        onOpenNewPatient={canQuickPatient ? () => setPatientModalOpen(true) : undefined}
      />

      <QuickAppointmentModal
        isOpen={appointmentModalOpen && (canQuickAppointment || appointmentModalPending)}
        accessBlocked={!canQuickAppointment}
        onPendingChange={setAppointmentModalPending}
        onClose={() => setAppointmentModalOpen(false)}
        onSuccess={() => {
          setAppointmentModalOpen(false);
          if (pathname === "/appointments") {
            window.location.reload();
          }
        }}
      />

      <QuickPatientModal
        isOpen={patientModalOpen && canQuickPatient}
        onClose={() => setPatientModalOpen(false)}
        onSuccess={(patient) => {
          setPatientModalOpen(false);
          router.push(`/patients/${patient.id}`);
        }}
      />

      <ShortcutsHelpModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <AiStaffChatModal
        isOpen={aiChatOpen}
        onClose={() => setAiChatOpen(false)}
        onNavigate={(href, opts) => {
          const targetPath = href.split("?")[0]?.split("#")[0] ?? href;
          const targetModule = routeModuleKeyForPath(targetPath, session.role);
          if (
            targetModule &&
            !isVerifiedOwner &&
            (session.moduleVisibility?.[targetModule] === false ||
              !isNavHrefVisible(targetPath, targetModule, navCtx))
          ) {
            return;
          }
          router.push(href);
          if (!opts?.keepOpen) setAiChatOpen(false);
        }}
        onRefresh={() => router.refresh()}
      />

      {/* شريط سفلي على الهاتف */}
      {moreOpen ? (
        <button
          aria-label="إغلاق القائمة"
          onClick={() => setMoreOpen(false)}
          className="fixed inset-0 z-20 bg-navy-900/20 lg:hidden"
        />
      ) : null}

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden">
        {moreOpen ? (
          <div className="max-h-[calc(100dvh-5rem-env(safe-area-inset-bottom))] overflow-y-auto overscroll-contain border-b border-slate-100 p-2">
            {nav.slice(4).map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-700"
              >
                <Icon name={item.icon} className="h-[18px] w-[18px] shrink-0" />
                <span className="flex-1">{item.label}</span>
                <Badge item={item} badges={badges} />
              </a>
            ))}
            {canShowDisplayLink && (
              <a href="/display" target="_blank" rel="noopener"
                className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500">
                <Icon name="screen" className="h-[18px] w-[18px] shrink-0" /> شاشة الصالة
              </a>
            )}
            {canShowBookLink && (
              <a href="/book" target="_blank" rel="noopener"
                className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500">
                <Icon name="link" className="h-[18px] w-[18px] shrink-0" /> صفحة حجز المرضى
              </a>
            )}
            <a href="/account"
              className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold text-slate-500">
              <Icon name="user" className="h-[18px] w-[18px] shrink-0" /> حسابي وكلمة المرور
            </a>
          </div>
        ) : null}

        <div className="flex justify-around">
          {nav.slice(0, 4).map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-label={item.mobileLabel ? `${item.mobileLabel}: ${item.label}` : undefined}
              aria-current={isActive(item.href) ? "page" : undefined}
              className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-bold ${
                isActive(item.href) ? "text-navy-900" : "text-slate-600"
              }`}
            >
              <Icon name={item.icon} className="h-5 w-5" />
              <span>{item.mobileLabel ?? item.label}</span>
              <Badge item={item} badges={badges} floating />
            </a>
          ))}
          <button
            onClick={() => setMoreOpen((open) => !open)}
            aria-expanded={moreOpen}
            className={`relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] font-bold ${
              moreOpen || restActive ? "text-navy-900" : "text-slate-600"
            }`}
          >
            <Icon name="menu" className="h-5 w-5" />
            المزيد
            {!moreOpen && badges.requests > 0 && nav.slice(4).some((i) => i.badge === "requests") ? (
              <span className="absolute -top-0.5 left-1/4 rounded-full bg-accent-500 px-1.5 py-0.5 text-[10px] font-extrabold text-navy-950">
                {badges.requests}
              </span>
            ) : null}
          </button>
        </div>
      </nav>
    </div>
  );
}

function Badge({ item, badges, floating = false }: {
  item: NavItem;
  badges: { requests: number; lab: number; messages: number; urgentMessages: number };
  floating?: boolean;
}) {
  if (!item.badge) return null;
  const count = badges[item.badge];
  if (!count) return null;
  // شارة الرسائل تحمرّ وتنبض ما دامت عاجلة غير مقروءة — لون واحد للجميع:
  // البرتقالي «عندك رسائل»، والأحمر «عندك مريض يستغيث».
  const urgent = item.badge === "messages" && badges.urgentMessages > 0;
  return (
    <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
      urgent ? "animate-pulse bg-danger-600 text-white" : "bg-accent-500 text-navy-950"
    } ${floating ? "absolute -top-0.5 left-1/4" : ""}`}>
      {count}
    </span>
  );
}
