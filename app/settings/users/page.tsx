"use client";
import { filterStaffRows, staffListPage, type StaffStatusFilter } from "@/lib/staff-list-view";

import { Shield } from "lucide-react";
import { canOpenStaffPermissionsWorkspace } from "@/lib/staff-permissions-workspace";
import StaffPermissionsSection from "@/components/settings/StaffPermissionsSection";
import { OwnerTrashModal } from "@/components/hr/OwnerTrashModal";
import { OwnerRecordActionMenu } from "@/components/owner/OwnerRecordActionMenu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import { ROLE_LABEL } from "@/lib/roles";
import {
  PRESET_SPECIALTIES,
  PRESET_BRANCHES,
  DEFAULT_DOCTOR_PERMISSIONS,
  DEFAULT_DOCTOR_COMMISSION_CONFIG,
  parseDoctorPermissions,
  parseDoctorCommissionConfig,
} from "@/lib/doctor-permissions";
import { useSessionActions } from "@/components/SessionProvider";
import { reviewStaffPermissionChanges } from "@/lib/staff-permission-review";
import { linkedDoctorSpecialties } from "@/lib/clinician-specialty-display";
import { doctorPermissionsDraftChanged } from "@/lib/doctor-permissions-draft";
import {
  EMPTY_SPECIAL_RATE,
  INITIAL_CREATE_FORM,
  INITIAL_EDIT_FORM,
  isFinanceStaff,
  type ClinicServiceItem,
  type CreateUserFormState,
  type DoctorParty,
  type EditUserFormState,
  type EditorTab,
  type StaffAccount,
} from "@/components/settings/users/types";
import {
  addSpecialRateToConfig,
  removeSpecialRateFromConfig,
  updateSpecialRatePercentInConfig,
} from "@/components/settings/users/helpers";
import { renderCreateUserForm } from "@/components/settings/users/CreateUserForm";
import { renderUserRoleBadges } from "@/components/settings/users/UserCardBadges";
import { renderEditUserModal } from "@/components/settings/users/EditUserModal";
import { renderUserFiltersBar } from "@/components/settings/users/UserFiltersBar";

export default function UsersAndDoctorsPage() {
  const { refreshSession } = useSessionActions();
  const [users, setUsers] = useState<StaffAccount[]>([]);
  const [viewerIsOwner, setViewerIsOwner] = useState(false);
  const [permissionsPanelOpen, setPermissionsPanelOpen] = useState(false);
  const [permissionsNavigationBlocked, setPermissionsNavigationBlocked] = useState(false);
  const [permissionsPanelContext, setPermissionsPanelContext] = useState({ revision: 0, selectedId: null as number | null });
  const permissionsProfileTarget = useRef<number | null>(null);
  useEffect(() => {
    if (viewerIsOwner && window.location.hash === "#staff-permissions") {
      setPermissionsPanelOpen(true);
      requestAnimationFrame(() => document.getElementById("staff-permissions")?.scrollIntoView());
    }
  }, [viewerIsOwner]);
  const [viewerUserId, setViewerUserId] = useState<number | null>(null);
  const [clinicServices, setClinicServices] = useState<ClinicServiceItem[]>([]);
  const [doctorParties, setDoctorParties] = useState<DoctorParty[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tabFilter, setTabFilter] = useState<"all" | "doctor" | "reception" | "admin">("all");
  const [statusFilter, setStatusFilter] = useState<StaffStatusFilter>("all");
  const [accountPage, setAccountPage] = useState(1);
  const [accountPageSize, setAccountPageSize] = useState<"all" | 20>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Dialogs
  const [adding, setAdding] = useState(false);
  const [ownerTrashOpen, setOwnerTrashOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<StaffAccount | null>(null);
  const [focusPassword, setFocusPassword] = useState(false);
  const [activeEditorTab, setActiveEditorTab] = useState<EditorTab>("basic");

  const editorOwner = useRef<object | null>(null);

  // State for adding a new special service rate
  const [newSpecialRate, setNewSpecialRate] = useState({ ...EMPTY_SPECIAL_RATE });

  // Create Form State
  const [createForm, setCreateForm] = useState<CreateUserFormState>({ ...INITIAL_CREATE_FORM });

  // Edit Form State
  const [editForm, setEditForm] = useState<EditUserFormState>({
    ...INITIAL_EDIT_FORM,
    permissions: { ...DEFAULT_DOCTOR_PERMISSIONS },
    commissionConfig: { ...DEFAULT_DOCTOR_COMMISSION_CONFIG },
  });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [usersRes, meRes, servicesRes, partiesRes] = await Promise.all([
        fetch("/api/users", { cache: "no-store" }),
        fetch("/api/auth/me", { cache: "no-store" }).catch(() => null),
        fetch("/api/services?all=1", { cache: "no-store" }).catch(() => null),
        fetch("/api/parties?kind=doctor", { cache: "no-store" }).catch(() => null),
      ]);
      const payload = await usersRes.json();
      if (!usersRes.ok) throw new Error(payload?.message ?? "تعذّر التحميل.");
      const loadedUsers = payload as StaffAccount[];
      setUsers(loadedUsers);
      setEditingUser((current) =>
        current ? loadedUsers.find((entry) => entry.id === current.id) ?? current : null,
      );

      if (meRes && meRes.ok) {
        const me = (await meRes.json().catch(() => null)) as { isOwner?: boolean; id?: number } | null;
        setViewerIsOwner(me?.isOwner === true);
        setViewerUserId(typeof me?.id === "number" ? me.id : null);
      }

      if (servicesRes && servicesRes.ok) {
        const servs = await servicesRes.json().catch(() => []);
        if (Array.isArray(servs)) {
          setClinicServices(servs as ClinicServiceItem[]);
        }
      }

      /* جهات الأطباء (V2 §٣٥): ربط الحساب بجهته هو أساس عزل الخادم — بلا ربطٍ
         يبقى الطبيب على السلوك القديم حتى يربطه المدير. */
      if (partiesRes && partiesRes.ok) {
        const parties = await partiesRes.json().catch(() => []);
        if (Array.isArray(parties)) {
          setDoctorParties(parties as DoctorParty[]);
        }
      }
      setError(null);
      return loadedUsers;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "تعذّر التحميل.");
    } finally {
      setLoading(false);
    }
  }, []);

  const handleAddSpecialRate = (override?: {
    name: string;
    percent: number;
    category?: string;
    serviceId?: number;
  }) => {
    const targetName = (override?.name ?? newSpecialRate.serviceName).trim();
    const targetPercent = override?.percent !== undefined ? override.percent : newSpecialRate.percent;
    const targetCategory = override?.category ?? newSpecialRate.category;
    const targetServiceId = override?.serviceId !== undefined ? override.serviceId : newSpecialRate.serviceId;
    const targetNote = override ? "" : newSpecialRate.note.trim();

    if (!targetName) return;

    const validPercent = Math.max(0, Math.min(100, targetPercent));
    setEditForm((c) => ({
      ...c,
      commissionConfig: addSpecialRateToConfig(c.commissionConfig, {
        targetName,
        validPercent,
        targetCategory,
        targetServiceId,
        targetNote,
      }),
    }));

    // Reset input fields
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
  };

  const handleRemoveSpecialRate = (rateId: string, serviceName: string, serviceId?: number) => {
    setEditForm((c) => ({
      ...c,
      commissionConfig: removeSpecialRateFromConfig(c.commissionConfig, rateId, serviceName, serviceId),
    }));
  };

  const handleUpdateSpecialRatePercent = (rateId: string, newPercent: number) => {
    setEditForm((c) => ({
      ...c,
      commissionConfig: updateSpecialRatePercentInConfig(c.commissionConfig, rateId, newPercent),
    }));
  };

  useEffect(() => {
    void load();
  }, [load]);

  const send = useCallback(
    async (run: () => Promise<Response>) => {
      if (busy) return false;
      setBusy(true);
      setError(null);
      setSuccess(null);
      try {
        const response = await run();
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          setError(payload?.message ?? "تعذّر التنفيذ.");
          return false;
        }
        await Promise.all([load(), refreshSession()]);
        return true;
      } catch {
        setError("تعذّر الاتصال بالخادم.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, load, refreshSession],
  );

  const closeEditor = () => {
    if (permissionsProfileTarget.current !== null) {
      const selectedId = permissionsProfileTarget.current;
      permissionsProfileTarget.current = null;
      setPermissionsPanelContext((current) => ({ revision: current.revision + 1, selectedId }));
    }
    editorOwner.current = null;
    setEditingUser(null);
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
  };

  function openPermissionsWorkspace(user?: StaffAccount) {
    if (!viewerIsOwner || permissionsNavigationBlocked) return;
    if (user && !canOpenStaffPermissionsWorkspace(viewerIsOwner, viewerUserId, user)) return;
    setAdding(false);
    closeEditor();
    setPermissionsPanelContext((current) => ({ revision: current.revision + 1, selectedId: user?.id ?? null }));
    setPermissionsPanelOpen(true);
    requestAnimationFrame(() => document.getElementById("staff-permissions")?.scrollIntoView({ block: "start" }));
  }

  const openEditor = (user: StaffAccount, initialTab: EditorTab = "basic", focusPasswordField = false) => {
    setFocusPassword(focusPasswordField);
    // The GET projection may contain a legacy map plus a synthesized empty rule
    // array. Re-parsing loses that map, so detect it before producing the draft.
    const legacyServiceRatesReadOnly =
      Object.keys(user.commissionConfig?.serviceRates ?? {}).length > 0 &&
      !user.commissionConfig?.customServiceRates?.length;
    const commissionBaseline = parseDoctorCommissionConfig(user.commissionConfig);
    const permissionsBaseline = parseDoctorPermissions(user.permissions, user.role);
    const owner = {};
    editorOwner.current = owner;
    setError(null);
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
    setEditingUser(user);
    setActiveEditorTab(
      user.role === "doctor" ||
        user.role === "reception" ||
        user.role === "cashier" ||
        user.role === "accountant" ||
        user.role === "admin"
        ? initialTab
        : "basic",
    );
    setEditForm({
      owner,
      receptionPermissionRevision: user.receptionPermissionRevision,
      doctorPermissionsRevision: user.doctorPermissionsRevision,
      permissionsBaseline,
      roleBaseline: user.role,
      activationBaseline: user.isActive,
      commissionBaseline,
      legacyServiceRatesReadOnly,
      displayName: user.displayName,
      role: user.role,
      isActive: user.isActive,
      specialty: user.specialty ?? (user.role === "doctor" ? PRESET_SPECIALTIES[0] : ""),
      branch: user.branch ?? PRESET_BRANCHES[0],
      newPassword: "",
      permissions: permissionsBaseline,
      commissionConfig: commissionBaseline,
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const config = {
      ...DEFAULT_DOCTOR_COMMISSION_CONFIG,
      defaultPercent: createForm.defaultPercent,
    };
    const permissions =
      createForm.role === "doctor"
        ? createForm.financialScope === "clinic_and_own"
          ? {
              ...DEFAULT_DOCTOR_PERMISSIONS,
              financialScope: "clinic_and_own" as const,
              canViewClinicRevenue: true,
              canViewClinicFinance: true,
              canViewCostPrices: true,
              canViewExpenses: true,
              canViewClinicProfits: true,
            }
          : { ...DEFAULT_DOCTOR_PERMISSIONS }
        : undefined;

    const ok = await send(() =>
      fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: createForm.username,
          displayName: createForm.displayName,
          password: createForm.password,
          role: createForm.role,
          specialty: createForm.role === "doctor" ? createForm.specialty : undefined,
          branch: createForm.branch,
          permissions,
          commissionConfig: createForm.role === "doctor" ? config : undefined,
        }),
      }),
    );

    if (ok) {
      setSuccess("تم إنشاء الحساب بنجاح.");
      setAdding(false);
      setCreateForm({ ...INITIAL_CREATE_FORM });
    }
  };

  const toggleActive = async (target: StaffAccount) => {
    if (target.isBoundOwner) return;
    const ok = await send(() =>
      fetch(`/api/users/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !target.isActive }),
      }),
    );
    if (ok) {
      setSuccess(
        target.isActive
          ? `تم تعطيل حساب ${target.displayName} بأمان دون مسح تاريخ التدقيق.`
          : `تم تفعيل حساب ${target.displayName} بنجاح.`,
      );
    }
  };

  const handleSaveEdit = async () => {
    const owner = editForm.owner;
    if (!editingUser || !owner || editorOwner.current !== owner) return;
    // Identity records explicit financial interaction, including entering the
    // same displayed number. Basic/permission changes retain the baseline.
    const editsCommission =
      !separateRoleTransition &&
      editForm.role === "doctor" &&
      editForm.commissionConfig !== editForm.commissionBaseline;
    if (editsCommission && editForm.legacyServiceRatesReadOnly) {
      setError("لا يمكن حفظ تعديل مالي لهذه القواعد القديمة بأمان. يمكنك حفظ البيانات الأساسية فقط.");
      return;
    }
    const patchBody: Record<string, unknown> = {
      displayName: editForm.displayName,
      specialty: editForm.specialty,
      branch: editForm.branch,
    };
    const sameReceptionRole = editForm.roleBaseline === "reception" && editForm.role === "reception";
    if (sameReceptionRole) {
      if (editForm.specialty === (editingUser.specialty ?? "")) delete patchBody.specialty;
      if (editForm.branch === (editingUser.branch ?? PRESET_BRANCHES[0])) delete patchBody.branch;
    }
    const doctorForm = editForm.roleBaseline === "doctor" || editForm.role === "doctor" || sameReceptionRole;
    if (!doctorForm || editForm.roleBaseline !== editForm.role) patchBody.role = editForm.role;
    if (!doctorForm || editForm.activationBaseline !== editForm.isActive) patchBody.isActive = editForm.isActive;

    if (editForm.newPassword.trim()) {
      patchBody.password = editForm.newPassword.trim();
    }

    const sameDoctorRole = editForm.roleBaseline === "doctor" && editForm.role === "doctor";
    const changedDoctorPermissions =
      sameDoctorRole && doctorPermissionsDraftChanged(editForm.permissionsBaseline, editForm.permissions);
    const changedReceptionPermissions =
      sameReceptionRole &&
      reviewStaffPermissionChanges("reception", editForm.permissionsBaseline, editForm.permissions, true).length > 0;
    if (
      !separateRoleTransition &&
      (!sameReceptionRole || changedReceptionPermissions) &&
      (!sameDoctorRole || changedDoctorPermissions) &&
      !isFinanceStaff(editForm.roleBaseline) &&
      !isFinanceStaff(editForm.role) &&
      (editForm.role === "doctor" ||
        editForm.role === "reception" ||
        (editForm.role === "admin" && viewerIsOwner))
    ) {
      if (editForm.roleBaseline === "doctor") {
        if (!editForm.doctorPermissionsRevision) {
          setError("تعذّر التحقق من نسخة أذونات الطبيب. حدّث المستخدمين قبل حفظ الأذونات.");
          return;
        }
        patchBody.doctorPermissionsRevision = editForm.doctorPermissionsRevision;
      }
      const legacyPermissions = { ...(editForm.permissions as unknown as Record<string, unknown>) };
      delete legacyPermissions.moduleVisibility;
      patchBody.permissions = legacyPermissions;
      if (editingUser.role === "reception") patchBody.receptionPermissionRevision = editForm.receptionPermissionRevision;
    }

    if (editsCommission) {
      patchBody.commissionConfig = editForm.commissionConfig;
    }

    const ok = await send(() =>
      fetch(`/api/users/${editingUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patchBody),
      }),
    );

    if (ok && editorOwner.current === owner) {
      notifyStaffAccessUpdated(editingUser.id);
      setSuccess(
        patchBody.permissions
          ? `تم تحديث بيانات وصلاحيات ${editForm.displayName} بنجاح.`
          : `تم تحديث بيانات حساب ${editForm.displayName} بنجاح.`,
      );
      closeEditor();
    }
  };

  const specialtyByDoctor = useMemo(() => linkedDoctorSpecialties(users), [users]);
  const canEditOwnerSpecialty =
    editingUser?.isBoundOwner === true &&
    viewerIsOwner &&
    viewerUserId === editingUser.id &&
    editingUser.partyId != null;

  const roleIsChanging = editingUser !== null && editForm.roleBaseline !== editForm.role;
  const financeRoleTransition =
    roleIsChanging &&
    editingUser !== null &&
    (isFinanceStaff(editForm.roleBaseline) || isFinanceStaff(editForm.role));
  const doctorRoleTransition =
    roleIsChanging && (editForm.roleBaseline === "doctor" || editForm.role === "doctor");
  const separateRoleTransition = financeRoleTransition || doctorRoleTransition;
  const permissionChanges =
    editingUser && !roleIsChanging
      ? reviewStaffPermissionChanges(
          editForm.role,
          editForm.role === "doctor"
            ? editForm.permissionsBaseline
            : parseDoctorPermissions(editingUser.permissions, editingUser.role),
          editForm.permissions,
          viewerIsOwner,
        )
      : [];

  const filteredUsers = useMemo(
    () => filterStaffRows(users, tabFilter, statusFilter, searchQuery),
    [users, tabFilter, statusFilter, searchQuery],
  );
  const accountView = staffListPage(filteredUsers, accountPage, accountPageSize);

  return (
    <main
      className={`mx-auto p-4 pb-24 text-slate-800 ${viewerIsOwner && permissionsPanelOpen ? "max-w-7xl" : "max-w-5xl"}`}
      dir="rtl"
    >
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-navy-900">الطاقم والصلاحيات</h1>
            <span className="rounded-full bg-brand-blue/10 px-2.5 py-0.5 text-xs font-bold text-brand-blue">
              {users.length} مستخدم
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            إدارة حسابات الأطباء والموظفين، الصلاحيات الدقيقة، ونِسب وتصنيفات احتساب المستحقات
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {viewerIsOwner && (
            <>
              <button
                type="button"
                disabled={permissionsNavigationBlocked || !!editingUser}
                onClick={() => setOwnerTrashOpen(true)}
                data-testid="users-open-owner-trash"
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-extrabold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                🗑️ سلة محذوفات المالك (30 يومًا)
              </button>
              <button
                type="button"
                disabled={permissionsNavigationBlocked || !!editingUser}
                onClick={() => (permissionsPanelOpen ? setPermissionsPanelOpen(false) : openPermissionsWorkspace())}
                className="inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-900 disabled:opacity-50"
              >
                <Shield aria-hidden="true" className="h-4 w-4" />
                {permissionsPanelOpen ? "العودة لقائمة الحسابات" : "لوحة صلاحيات الوحدات"}
              </button>
            </>
          )}
          <a
            href="/settings"
            aria-disabled={permissionsNavigationBlocked}
            onClick={(event) => {
              if (permissionsNavigationBlocked) event.preventDefault();
            }}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-800 transition-colors hover:bg-slate-50"
          >
            ‹ رجوع للإعدادات
          </a>
          <button
            disabled={permissionsNavigationBlocked || !!editingUser}
            onClick={() => {
              setPermissionsPanelOpen(false);
              setAdding(true);
              closeEditor();
            }}
            className="rounded-xl bg-brand-orange px-4 py-2 text-xs font-extrabold text-white shadow-sm transition-opacity hover:opacity-90"
          >
            + إضافة طبيب / مستخدم جديد
          </button>
        </div>
      </header>

      {/* Alerts */}
      {error && !editingUser && (
        <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-bold text-red-700">
          ⚠️ {error}
        </div>
      )}
      {success && (
        <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-bold text-emerald-800">
          ✓ {success}
        </div>
      )}

      {viewerIsOwner && permissionsPanelOpen && (
        <div hidden={!!editingUser}>
          <StaffPermissionsSection
            key={permissionsPanelContext.revision}
            initialSelectedId={permissionsPanelContext.selectedId}
            onNavigationBlockedChange={setPermissionsNavigationBlocked}
            onClose={() => setPermissionsPanelOpen(false)}
            onEditReception={async (id, intent) => {
              if (!viewerIsOwner || busy) return;
              const refreshed = await load();
              const target = refreshed?.find((user) => user.id === id && user.role === "reception" && user.isActive);
              if (!target) {
                setError("تعذّر فتح حساب الاستقبال. أعد تحميل القائمة.");
                return;
              }
              permissionsProfileTarget.current = id;
              openEditor(target, "basic", intent === "password");
            }}
          />
        </div>
      )}

      <div hidden={viewerIsOwner && permissionsPanelOpen}>
        <h2 id="user-accounts" className="mb-3 mt-6 text-base font-black text-navy-900">
          إدارة حسابات المستخدمين والأطباء
        </h2>
        {/* Filter Tabs, Search & Status Controls */}
        {renderUserFiltersBar({
          tabFilter,
          setTabFilter,
          searchQuery,
          setSearchQuery,
          statusFilter,
          setStatusFilter,
          accountPageSize,
          setAccountPageSize,
          setAccountPage,
          loading,
          start: accountView.start,
          end: accountView.end,
          total: accountView.total,
          loadedCount: users.length,
        })}

        {/* User Creation Form */}
        {adding &&
          renderCreateUserForm({
            createForm,
            setCreateForm,
            busy,
            onSubmit: handleCreate,
            onCancel: () => setAdding(false),
          })}

        {/* Users List */}
        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-400">
            جارٍ تحميل الحسابات والصلاحيات…
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-12 text-center text-sm text-slate-400">
            لا يوجد مستخدمون يطابقون البحث.
          </div>
        ) : (
          <div className="space-y-3">
            {accountView.rows.map((user) => {
              const isDoctor = user.role === "doctor";
              const comm = parseDoctorCommissionConfig(user.commissionConfig);
              const perms = parseDoctorPermissions(user.permissions, user.role);
              const linkedSpecialty = user.partyId == null ? undefined : specialtyByDoctor.get(user.partyId);
              const ownOwnerSpecialty = user.isBoundOwner ? user.specialty?.trim() : undefined;

              return (
                <div
                  key={user.id}
                  data-user-account-id={user.id}
                  className={`rounded-2xl border p-4 transition-all ${
                    user.isActive
                      ? "border-slate-200 bg-white shadow-xs hover:border-slate-300"
                      : "border-slate-200 bg-slate-50/70 opacity-70"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {/* Basic Column */}
                    <div className="flex items-start gap-3">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl font-bold ${
                          isDoctor
                            ? "bg-emerald-100 text-emerald-800"
                            : user.role === "admin"
                            ? "bg-purple-100 text-purple-800"
                            : "bg-blue-100 text-blue-800"
                        }`}
                      >
                        {isDoctor ? "👨‍⚕️" : user.role === "admin" ? "🛡️" : "📋"}
                      </div>

                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-extrabold text-navy-900">{user.displayName}</h3>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold ${
                              user.isActive
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-red-50 text-red-700"
                            }`}
                          >
                            {user.isActive ? "حساب نشط" : "موقوف"}
                          </span>
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                            {ROLE_LABEL[user.role]}
                          </span>
                          {user.isBoundOwner ? (
                            <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
                              المالك المرتبط
                            </span>
                          ) : null}
                          {user.partyName ? (
                            <span className="rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-900">
                              طبيب مرتبط: {user.partyName}
                              {linkedSpecialty ? (
                                <span> · {linkedSpecialty}</span>
                              ) : ownOwnerSpecialty ? (
                                <span> · تخصص المالك: {ownOwnerSpecialty}</span>
                              ) : user.isBoundOwner ? (
                                <span> · التخصص غير مسجّل</span>
                              ) : null}
                            </span>
                          ) : null}
                          {perms.canCancelMistakenInvoices ? (
                            <span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                              🧾 إلغاء فاتورة بالخطأ
                            </span>
                          ) : null}
                        </div>

                        <p className="mt-0.5 text-xs text-slate-500">
                          <span dir="ltr" className="font-mono text-[11px] text-slate-600">
                            @{user.username}
                          </span>
                          {user.specialty && !user.isBoundOwner && (
                            <span className="mr-2 font-medium text-emerald-800">
                              • {user.specialty}
                            </span>
                          )}
                          {user.branch && (
                            <span className="mr-2 text-slate-400">• فرع: {user.branch}</span>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Doctor / Reception Badges */}
                    {renderUserRoleBadges(user, comm, perms)}

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {user.isBoundOwner && viewerUserId !== user.id ? (
                        <span
                          data-testid={`protected-owner-badge-${user.id}`}
                          className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900"
                        >
                          🔒 حساب المالك محمي
                        </span>
                      ) : (
                        <>
                          {isDoctor ||
                          (user.role === "assistant" && canOpenStaffPermissionsWorkspace(viewerIsOwner, viewerUserId, user)) ||
                          user.role === "reception" ||
                          user.role === "cashier" ||
                          user.role === "accountant" ||
                          (user.role === "admin" && viewerIsOwner) ? (
                            <button
                              onClick={() =>
                                canOpenStaffPermissionsWorkspace(viewerIsOwner, viewerUserId, user)
                                  ? openPermissionsWorkspace(user)
                                  : openEditor(user, "permissions")
                              }
                              className="rounded-xl border border-brand-blue/30 bg-brand-blue/5 px-3 py-1.5 text-xs font-bold text-brand-blue transition-colors hover:bg-brand-blue/10"
                            >
                              الأذونات التفصيلية
                            </button>
                          ) : null}
                          {isDoctor ? (
                            <button
                              onClick={() => openEditor(user, "commission")}
                              className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 transition-colors hover:bg-emerald-100"
                            >
                              💰 النِسب والأتعاب
                            </button>
                          ) : null}

                          <button
                            onClick={() => openEditor(user, "basic")}
                            className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition-colors hover:bg-slate-50"
                          >
                            تعديل الملف
                          </button>
                          {viewerIsOwner && !user.isBoundOwner ? (
                            <OwnerRecordActionMenu
                              isOwner={viewerIsOwner}
                              entityKind="user"
                              entityId={user.id}
                              entityLabel={`${user.displayName} (@${user.username})`}
                              alternativeButtonLabel={user.isActive ? "تعطيل الحساب بأمان" : "تفعيل الحساب"}
                              onCompleted={() => void load()}
                              onTriggerAlternative={() => {
                                void toggleActive(user);
                              }}
                            />
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!loading && accountPageSize !== "all" && accountView.total > 0 && (
          <nav aria-label="صفحات حسابات المستخدمين" className="my-4 flex flex-wrap items-center gap-3 text-sm">
            <button
              type="button"
              className="rounded-lg border px-3 py-2 disabled:opacity-50"
              disabled={accountView.page === 1}
              onClick={() => setAccountPage(accountView.page - 1)}
            >
              الصفحة السابقة
            </button>
            <span>
              الصفحة {accountView.page} من {accountView.pages}
            </span>
            <button
              type="button"
              className="rounded-lg border px-3 py-2 disabled:opacity-50"
              disabled={accountView.page === accountView.pages}
              onClick={() => setAccountPage(accountView.page + 1)}
            >
              الصفحة التالية
            </button>
          </nav>
        )}
      </div>

      {/* Doctor / User Dedicated Modal Drawer */}
      {editingUser &&
        renderEditUserModal({
          editingUser,
          editForm,
          setEditForm,
          activeEditorTab,
          setActiveEditorTab,
          newSpecialRate,
          setNewSpecialRate,
          clinicServices,
          doctorParties,
          specialtyByDoctor,
          canEditOwnerSpecialty,
          viewerIsOwner,
          busy,
          focusPassword,
          error,
          roleIsChanging,
          separateRoleTransition,
          permissionChanges,
          onClose: closeEditor,
          onSave: handleSaveEdit,
          onLinkDoctorParty: (partyId) =>
            void send(() =>
              fetch(`/api/users/${editingUser.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  action: "link_doctor",
                  partyId,
                }),
              }),
            ),
          onOpenPermissionsWorkspace: openPermissionsWorkspace,
          onAddSpecialRate: handleAddSpecialRate,
          onRemoveSpecialRate: handleRemoveSpecialRate,
          onUpdateSpecialRatePercent: handleUpdateSpecialRatePercent,
        })}

      {viewerIsOwner ? (
        <OwnerTrashModal
          open={ownerTrashOpen}
          onClose={() => setOwnerTrashOpen(false)}
          onChanged={() => void load()}
        />
      ) : null}
    </main>
  );
}
