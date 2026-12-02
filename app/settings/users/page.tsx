"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/roles";
import {
  type DoctorPermissions,
  type DoctorCommissionConfig,
  type CommissionCalculationMode,
  type CustomDoctorServiceRate,
  PRESET_SPECIALTIES,
  PRESET_BRANCHES,
  DEFAULT_DOCTOR_PERMISSIONS,
  DEFAULT_DOCTOR_COMMISSION_CONFIG,
  parseDoctorPermissions,
  parseDoctorCommissionConfig,
} from "@/lib/doctor-permissions";
import { toInputAmount } from "@/lib/money";
import { CommissionCategoryEditor } from "@/components/settings/CommissionCategoryEditor";
import { useSessionActions } from "@/components/SessionProvider";
import { LegacyRoleSettings } from "@/components/staff-access/LegacyRoleSettings";
import { reviewStaffPermissionChanges } from "@/lib/staff-permission-review";
import { linkedDoctorSpecialties } from "@/lib/clinician-specialty-display";

interface ClinicServiceItem {
  id: number;
  name: string;
  category: string | null;
  priceMinor: number;
}

interface StaffAccount {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  isActive: boolean;
  specialty?: string | null;
  branch?: string | null;
  /** جهة «طبيب» المرتبطة (V2 §٣٥) — ربط الحساب بجهته للعزل الخادم. */
  partyId?: number | null;
  partyName?: string | null;
  permissions?: DoctorPermissions | null;
  legacyPermissionRevision?: string | null;
  commissionConfig?: DoctorCommissionConfig | null;
  isBoundOwner?: boolean;
  createdAt: string;
}

/** جهات الأطباء من الدليل — لربط حساب الطبيب بجهته (V2 §٣٥/٣٧). */
interface DoctorParty {
  id: number;
  name: string;
}

const EMPTY_SPECIAL_RATE = {
  serviceMode: "from_list" as "from_list" | "custom_text",
  serviceId: null as number | null,
  serviceName: "",
  category: "ortho",
  percent: 35,
  note: "",
};

export default function UsersAndDoctorsPage() {
  const { refreshSession } = useSessionActions();
  const [users, setUsers] = useState<StaffAccount[]>([]);
  const [mayManageStaffAccess, setMayManageStaffAccess] = useState(false);
  const [viewerIsOwner, setViewerIsOwner] = useState(false);
  const [viewerUserId, setViewerUserId] = useState<number | null>(null);
  const [clinicServices, setClinicServices] = useState<ClinicServiceItem[]>([]);
  const [doctorParties, setDoctorParties] = useState<DoctorParty[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tabFilter, setTabFilter] = useState<"all" | "doctor" | "reception" | "admin">("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Dialogs
  const [adding, setAdding] = useState(false);
  const [editingUser, setEditingUser] = useState<StaffAccount | null>(null);
  const [activeEditorTab, setActiveEditorTab] = useState<"basic" | "permissions" | "commission">("basic");

  const editorOwner = useRef<object | null>(null);

  // State for adding a new special service rate
  const [newSpecialRate, setNewSpecialRate] = useState({ ...EMPTY_SPECIAL_RATE });

  // Create Form State
  const [createForm, setCreateForm] = useState({
    username: "",
    displayName: "",
    password: "",
    role: "doctor" as Role,
    specialty: PRESET_SPECIALTIES[0],
    branch: PRESET_BRANCHES[0],
    defaultPercent: 30,
  });

  // Edit Form State
  const [editForm, setEditForm] = useState<{
    owner: object | null;
    legacyPermissionRevision?: string | null;
    permissionBaseline: DoctorPermissions;
    commissionBaseline: DoctorCommissionConfig;
    legacyServiceRatesReadOnly: boolean;
    displayName: string;
    role: Role;
    isActive: boolean;
    specialty: string;
    branch: string;
    newPassword: string;
    permissions: DoctorPermissions;
    commissionConfig: DoctorCommissionConfig;
  }>({
    owner: null,
    permissionBaseline: DEFAULT_DOCTOR_PERMISSIONS,
    commissionBaseline: DEFAULT_DOCTOR_COMMISSION_CONFIG,
    legacyServiceRatesReadOnly: false,
    displayName: "",
    role: "doctor",
    isActive: true,
    specialty: "",
    branch: "",
    newPassword: "",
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

      const me = meRes?.ok ? await meRes.json().catch(() => null) : null;
      setViewerIsOwner(me?.isOwner === true);
      setViewerUserId(typeof me?.id === "number" ? me.id : null);
      setMayManageStaffAccess(me?.mayManageStaffAccess === true);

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
    const newEntry: CustomDoctorServiceRate = {
      id: `csr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      serviceName: targetName,
      percent: validPercent,
      serviceId: targetServiceId ?? undefined,
      category: targetCategory,
      note: targetNote || undefined,
    };

    setEditForm((c) => {
      const existing = c.commissionConfig.customServiceRates ?? [];
      const filtered = existing.filter(
        (r) =>
          r.serviceName.trim().toLowerCase() !== targetName.toLowerCase() &&
          (!targetServiceId || r.serviceId !== targetServiceId),
      );
      const updatedRates = [...filtered, newEntry];
      const newServiceRatesMap: Record<string, number> = {
        ...(c.commissionConfig.serviceRates ?? {}),
        [targetName.toLowerCase()]: validPercent,
      };
      if (targetServiceId) {
        newServiceRatesMap[String(targetServiceId)] = validPercent;
      }

      return {
        ...c,
        commissionConfig: {
          ...c.commissionConfig,
          customServiceRates: updatedRates,
          serviceRates: newServiceRatesMap,
        },
      };
    });

    // Reset input fields
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
  };

  const handleRemoveSpecialRate = (rateId: string, serviceName: string, serviceId?: number) => {
    setEditForm((c) => {
      const existing = c.commissionConfig.customServiceRates ?? [];
      const updated = existing.filter((r) => r.id !== rateId);
      const newServiceRatesMap = { ...(c.commissionConfig.serviceRates ?? {}) };
      delete newServiceRatesMap[serviceName.toLowerCase()];
      if (serviceId) delete newServiceRatesMap[String(serviceId)];

      return {
        ...c,
        commissionConfig: {
          ...c.commissionConfig,
          customServiceRates: updated,
          serviceRates: newServiceRatesMap,
        },
      };
    });
  };

  const handleUpdateSpecialRatePercent = (rateId: string, newPercent: number) => {
    const valid = Math.max(0, Math.min(100, newPercent));
    setEditForm((c) => {
      const existing = c.commissionConfig.customServiceRates ?? [];
      const updated = existing.map((r) => (r.id === rateId ? { ...r, percent: valid } : r));
      const target = existing.find((r) => r.id === rateId);
      const newServiceRatesMap = { ...(c.commissionConfig.serviceRates ?? {}) };
      if (target) {
        newServiceRatesMap[target.serviceName.toLowerCase()] = valid;
        if (target.serviceId) newServiceRatesMap[String(target.serviceId)] = valid;
      }

      return {
        ...c,
        commissionConfig: {
          ...c.commissionConfig,
          customServiceRates: updated,
          serviceRates: newServiceRatesMap,
        },
      };
    });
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
          if (response.status === 409) await load();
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
    editorOwner.current = null;
    setEditingUser(null);
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
  };

  const openEditor = (user: StaffAccount, initialTab: "basic" | "permissions" | "commission" = "basic") => {
    // The GET projection may contain a legacy map plus a synthesized empty rule
    // array. Re-parsing loses that map, so detect it before producing the draft.
    const legacyServiceRatesReadOnly = Object.keys(user.commissionConfig?.serviceRates ?? {}).length > 0
      && !user.commissionConfig?.customServiceRates?.length;
    const commissionBaseline = parseDoctorCommissionConfig(user.commissionConfig);
    const owner = {};
    editorOwner.current = owner;
    setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
    setEditingUser(user);
    setError(null);
    setActiveEditorTab(
      user.role === "doctor" ||
        user.role === "reception" ||
        user.role === "cashier" ||
        user.role === "accountant" ||
        user.role === "admin"
        ? initialTab
        : "basic",
    );
    const permissionBaseline = parseDoctorPermissions(user.permissions, user.role);
    setEditForm({
      owner,
      permissionBaseline,
      legacyPermissionRevision: user.legacyPermissionRevision,
      commissionBaseline,
      legacyServiceRatesReadOnly,
      displayName: user.displayName,
      role: user.role,
      isActive: user.isActive,
      specialty: user.specialty ?? (user.role === "doctor" ? PRESET_SPECIALTIES[0] : ""),
      branch: user.branch ?? PRESET_BRANCHES[0],
      newPassword: "",
      permissions: permissionBaseline,
      commissionConfig: commissionBaseline,
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const config = {
      ...DEFAULT_DOCTOR_COMMISSION_CONFIG,
      defaultPercent: createForm.defaultPercent,
    };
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
          commissionConfig: createForm.role === "doctor" ? config : undefined,
        }),
      }),
    );

    if (ok) {
      setSuccess("تم إنشاء الحساب بنجاح.");
      setAdding(false);
      setCreateForm({
        username: "",
        displayName: "",
        password: "",
        role: "doctor",
        specialty: PRESET_SPECIALTIES[0],
        branch: PRESET_BRANCHES[0],
        defaultPercent: 30,
      });
    }
  };

  const handleSaveEdit = async () => {
    const owner = editForm.owner;
    if (!editingUser || !owner || editorOwner.current !== owner) return;
    // Identity records explicit financial interaction, including entering the
    // same displayed number. Basic/permission changes retain the baseline.
    const editsCommission = editForm.role === "doctor"
      && editForm.commissionConfig !== editForm.commissionBaseline;
    if (editsCommission && editForm.legacyServiceRatesReadOnly) {
      setError("لا يمكن حفظ تعديل مالي لهذه القواعد القديمة بأمان. يمكنك حفظ البيانات الأساسية فقط.");
      return;
    }
    const patchBody: Record<string, unknown> = {
      displayName: editForm.displayName,
      ...(editForm.role !== editingUser.role && { role: editForm.role }),
      ...(editForm.isActive !== editingUser.isActive && { isActive: editForm.isActive }),
      specialty: editForm.specialty,
      branch: editForm.branch,
    };

    if (editForm.newPassword.trim()) {
      patchBody.password = editForm.newPassword.trim();
    }

    if (permissionChanges.length) {
      if (!editForm.legacyPermissionRevision) {
        setError("أعد فتح ملف الموظف لتحميل الأذونات الحالية قبل تعديلها.");
        return;
      }
      const changes = Object.fromEntries(permissionChanges.map(({ key, next }) => [key, next]));
      patchBody.permissions = editForm.role === "cashier" || editForm.role === "accountant"
        ? { financeAccess: changes } : changes;
      patchBody.legacyPermissionRevision = editForm.legacyPermissionRevision;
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
      setSuccess(`تم تحديث بيانات وصلاحيات ${editForm.displayName} بنجاح.`);
      closeEditor();
    }
  };

  const specialtyByDoctor = useMemo(() => linkedDoctorSpecialties(users), [users]);
  const canEditOwnerSpecialty = editingUser?.isBoundOwner === true &&
    viewerIsOwner && viewerUserId === editingUser.id &&
    editingUser.partyId != null;

  const roleIsChanging = editingUser !== null && editingUser.role !== editForm.role;
  const permissionChanges = viewerIsOwner && editingUser && !roleIsChanging
    ? reviewStaffPermissionChanges(
        editForm.role,
        editForm.permissionBaseline,
        editForm.permissions,
        viewerIsOwner,
      )
    : [];

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (tabFilter !== "all" && u.role !== tabFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = u.displayName.toLowerCase().includes(q);
        const matchesUser = u.username.toLowerCase().includes(q);
        const matchesSpec = (u.specialty ?? "").toLowerCase().includes(q);
        if (!matchesName && !matchesUser && !matchesSpec) return false;
      }
      return true;
    });
  }, [users, tabFilter, searchQuery]);

  return (
    <main className="mx-auto max-w-5xl p-4 pb-24 text-slate-800" dir="rtl">
      {/* Header */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-black text-navy-900">المستخدمون والأطباء</h1>
            <span className="rounded-full bg-brand-blue/10 px-2.5 py-0.5 text-xs font-bold text-brand-blue">
              {users.length} مستخدم
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            إدارة حسابات الأطباء والموظفين ونِسب احتساب المستحقات
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mayManageStaffAccess && (
            <a href="/staff-access" className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-bold text-blue-900">
              صلاحيات الطاقم حسب الوحدات
            </a>
          )}
          <a
            href="/settings"
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-800 transition-colors hover:bg-slate-50"
          >
            ‹ رجوع للإعدادات
          </a>
          <button
            onClick={() => {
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

      {/* Filter Tabs & Search */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl bg-slate-100 p-1">
          {(
            [
              { id: "all", label: "الجميع" },
              { id: "doctor", label: "الأطباء" },
              { id: "reception", label: "الاستقبال" },
              { id: "admin", label: "الإدارة" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              onClick={() => setTabFilter(tab.id)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all ${
                tabFilter === tab.id
                  ? "bg-white text-navy-900 shadow-sm"
                  : "text-slate-500 hover:text-slate-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="w-full sm:w-64">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="بحث بالاسم أو التخصص..."
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-brand-blue"
          />
        </div>
      </div>

      {/* User Creation Form */}
      {adding && (
        <form
          onSubmit={handleCreate}
          className="mb-6 rounded-2xl border-2 border-brand-blue/40 bg-white p-5 shadow-sm"
        >
          <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-black text-navy-900">إنشاء حساب مستخدم جديد</h2>
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="text-xs font-bold text-slate-400 hover:text-slate-600"
            >
              إلغاء ✕
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">الاسم الظاهر الكامل *</label>
              <input
                value={createForm.displayName}
                onChange={(e) => setCreateForm((c) => ({ ...c, displayName: e.target.value }))}
                placeholder="د. أحمد علي"
                required
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">اسم الدخول (إنجليزية فقط) *</label>
              <input
                value={createForm.username}
                onChange={(e) => setCreateForm((c) => ({ ...c, username: e.target.value }))}
                placeholder="dr.ahmed"
                dir="ltr"
                required
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">كلمة المرور (8 أحرف فأكثر) *</label>
              <input
                type="password"
                value={createForm.password}
                onChange={(e) => setCreateForm((c) => ({ ...c, password: e.target.value }))}
                placeholder="••••••••"
                dir="ltr"
                required
                minLength={8}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">الدور والوظيفة</label>
              <select
                value={createForm.role}
                onChange={(e) => setCreateForm((c) => ({ ...c, role: e.target.value as Role }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
              >
                {ROLES.map((role) => (
                  <option key={role} value={role}>
                    {ROLE_LABEL[role]}
                  </option>
                ))}
              </select>
            </div>

            {createForm.role === "doctor" && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">التخصص الطبي</label>
                  <input
                    list="specialties-list"
                    value={createForm.specialty}
                    onChange={(e) => setCreateForm((c) => ({ ...c, specialty: e.target.value }))}
                    placeholder="اختر أو اكتب التخصص..."
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                  />
                  <datalist id="specialties-list">
                    {PRESET_SPECIALTIES.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">النسبة الافتراضية للطبيب (%)</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="any"
                      min={0}
                      max={100}
                      value={createForm.defaultPercent}
                      onChange={(e) =>
                        setCreateForm((c) => ({ ...c, defaultPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))
                      }
                      className="w-24 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold"
                    />
                    <span className="text-xs text-slate-500">% من التحصيل الفعلي</span>
                  </div>
                </div>

              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-bold text-slate-700">الفرع التابع له</label>
              <select
                value={createForm.branch}
                onChange={(e) => setCreateForm((c) => ({ ...c, branch: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
              >
                {PRESET_BRANCHES.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-600"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={busy || !createForm.username.trim() || createForm.password.length < 8}
              className="rounded-xl bg-brand-orange px-5 py-2 text-xs font-extrabold text-white disabled:opacity-50"
            >
              {busy ? "جارٍ الحفظ..." : "حفظ وإنشاء الحساب"}
            </button>
          </div>
        </form>
      )}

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
          {filteredUsers.map((user) => {
            const isDoctor = user.role === "doctor";
            const comm = parseDoctorCommissionConfig(user.commissionConfig);
            const linkedSpecialty = user.partyId == null ? undefined : specialtyByDoctor.get(user.partyId);
            const ownOwnerSpecialty = user.isBoundOwner ? user.specialty?.trim() : undefined;

            return (
              <div
                key={user.id}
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
                            {linkedSpecialty ? <span> · {linkedSpecialty}</span> :
                              ownOwnerSpecialty ? <span> · تخصص المالك: {ownOwnerSpecialty}</span> :
                              user.isBoundOwner ? <span> · التخصص غير مسجّل</span> : null}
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

                  {/* Doctor Commission & Permissions Badges */}
                  {isDoctor && (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 px-3 py-1.5 text-right">
                        <div className="text-[10px] font-bold text-emerald-800">طريقة الاحتساب</div>
                        <div className="text-xs font-black text-emerald-900">
                          {comm.calculationMode === "by_category"
                            ? "نسب متغيرة حسب الخدمة"
                            : comm.calculationMode === "fixed"
                            ? "مبلغ ثابت"
                            : `${comm.defaultPercent}% عامة`}
                        </div>
                      </div>

                      {comm.customServiceRates && comm.customServiceRates.length > 0 && (
                        <div className="rounded-xl border border-teal-200 bg-teal-50/80 px-3 py-1.5 text-right">
                          <div className="text-[10px] font-bold text-teal-800">نسب خدمات خاصة</div>
                          <div className="text-xs font-black text-teal-950">
                            🎯 {comm.customServiceRates.length} خدمة محددة
                          </div>
                        </div>
                      )}
                    </div>
                  )}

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
                        {mayManageStaffAccess && (
                          <a href={`/staff-access?employee=${user.id}`} className="inline-flex min-h-11 items-center rounded-xl border border-navy-200 px-3 text-xs font-bold text-navy-800">
                            عرض صلاحيات الموظف
                          </a>
                        )}
                        {viewerIsOwner && user.role !== "admin" && user.role !== "assistant" ? (
                          <button
                            onClick={() => openEditor(user, "permissions")}
                            className="rounded-xl border border-brand-blue/30 bg-brand-blue/5 px-3 py-1.5 text-xs font-bold text-brand-blue transition-colors hover:bg-brand-blue/10"
                          >
                            إعدادات الدور الإضافية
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
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Doctor / User Dedicated Modal Drawer */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-200 p-4">
              <div>
                <h2 className="text-base font-black text-navy-900">
                  ملف {editingUser.role === "doctor" ? "الطبيب" : "المستخدم"}: {editingUser.displayName}
                </h2>
                <p className="text-xs text-slate-500">
                  اسم الدخول: <span dir="ltr" className="font-mono">@{editingUser.username}</span> • الدور: {ROLE_LABEL[editingUser.role]}
                </p>
              </div>
              <button
                onClick={closeEditor}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                ✕
              </button>
            </div>

            {error && (
              <div role="alert" className="mx-4 my-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-800">
                {error}
              </div>
            )}

            {/* Modal Tabs */}
            <div className="flex border-b border-slate-200 bg-slate-50 px-4">
              <button
                onClick={() => setActiveEditorTab("basic")}
                className={`border-b-2 px-4 py-2.5 text-xs font-bold transition-all ${
                  activeEditorTab === "basic"
                    ? "border-brand-blue text-brand-blue"
                    : "border-transparent text-slate-500 hover:text-slate-900"
                }`}
              >
                👤 البيانات الأساسية
              </button>
              {viewerIsOwner && !roleIsChanging && editForm.role !== "admin" && editForm.role !== "assistant" && (
                <button
                  onClick={() => setActiveEditorTab("permissions")}
                  className={`border-b-2 px-4 py-2.5 text-xs font-bold transition-all ${
                    activeEditorTab === "permissions"
                      ? "border-brand-blue text-brand-blue"
                      : "border-transparent text-slate-500 hover:text-slate-900"
                  }`}
                >
                  إعدادات الدور الإضافية
                </button>
              )}
              {editForm.role === "doctor" && (
                <button
                  onClick={() => setActiveEditorTab("commission")}
                  className={`border-b-2 px-4 py-2.5 text-xs font-bold transition-all ${
                    activeEditorTab === "commission"
                      ? "border-brand-blue text-brand-blue"
                      : "border-transparent text-slate-500 hover:text-slate-900"
                  }`}
                >
                  💰 النِسب وطريقة احتساب الأتعاب
                </button>
              )}
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 text-xs">
              {/* Tab 1: Basic Info */}
              {activeEditorTab === "basic" && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block font-bold text-slate-700">الاسم الظاهر</label>
                      <input
                        type="text"
                        value={editForm.displayName}
                        onChange={(e) => setEditForm((c) => ({ ...c, displayName: e.target.value }))}
                        className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block font-bold text-slate-700">الدور الوظيفي</label>
                      <select
                        value={editForm.role}
                        disabled={!viewerIsOwner || editingUser.isBoundOwner}
                        onChange={(e) => {
                          const role = e.target.value as Role;
                          setEditForm((current) => current.role === role ? current : ({
                            ...current,
                            role,
                            permissions: role === "reception" || current.role === "reception"
                              ? parseDoctorPermissions(role === editingUser.role ? editingUser.permissions : null, role)
                              : current.permissions,
                            commissionConfig: current.commissionBaseline,
                          }));
                          setNewSpecialRate({ ...EMPTY_SPECIAL_RATE });
                          setActiveEditorTab("basic");
                        }}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
                      >
                        {ROLES.map((role) => (
                          <option key={role} value={role}>
                            {ROLE_LABEL[role]}
                          </option>
                        ))}
                      </select>
                    </div>

                    {(editForm.role === "doctor" || canEditOwnerSpecialty) && (
                      <div>
                        <label htmlFor="edit-medical-specialty" className="mb-1 block font-bold text-slate-700">
                          {canEditOwnerSpecialty ? "التخصص الطبي للمالك" : "التخصص الطبي"}
                        </label>
                        <input
                          id="edit-medical-specialty"
                          list="edit-specialties-list"
                          maxLength={120}
                          placeholder={canEditOwnerSpecialty ? "مثال: أخصائي تقويم الأسنان والفكين" : undefined}
                          value={editForm.specialty}
                          onChange={(e) => setEditForm((c) => ({ ...c, specialty: e.target.value }))}
                          className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                        />
                        <datalist id="edit-specialties-list">
                          {PRESET_SPECIALTIES.map((s) => (
                            <option key={s} value={s} />
                          ))}
                        </datalist>
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block font-bold text-slate-700">الفرع التابع له</label>
                      <select
                        value={editForm.branch}
                        onChange={(e) => setEditForm((c) => ({ ...c, branch: e.target.value }))}
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
                      >
                        {PRESET_BRANCHES.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block font-bold text-slate-700">حالة الحساب</label>
                      <select
                        value={editForm.isActive ? "active" : "inactive"}
                        disabled={editingUser.isBoundOwner || editingUser.id === viewerUserId}
                        onChange={(e) =>
                          setEditForm((c) => ({ ...c, isActive: e.target.value === "active" }))
                        }
                        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold"
                      >
                        <option value="active">نشط ومفعل</option>
                        <option value="inactive">موقوف مؤقتاً</option>
                      </select>
                    </div>

                    {/* ربط حساب الطبيب بجهته (V2 §٣٥/٣٧/٣٩) — أساس عزل الخادم.
                        من دون ربطٍ يرى الطبيب كل المرضى (السلوك القديم) حتى يربطه
                        المدير؛ وربطه يخصّص رؤيته لمرضاه في كل استعلام. */}
                    {(editForm.role === "doctor" || (editingUser.isBoundOwner && viewerIsOwner)) && (
                      <div className="sm:col-span-2">
                        <label className="mb-1 block font-bold text-slate-700">
                          {editingUser.isBoundOwner
                            ? "ملف الطبيب المرتبط بحساب المالك (نفس تسجيل الدخول — دون حساب ثانٍ)"
                            : "جهة «طبيب» المرتبطة — أساس عزل مرضى الحساب في الخادم"}
                        </label>
                        <select
                          value={editingUser.partyId ?? ""}
                          onChange={(e) =>
                            send(() =>
                              fetch(`/api/users/${editingUser.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  action: "link_doctor",
                                  partyId: e.target.value ? Number(e.target.value) : null,
                                }),
                              }),
                            )
                          }
                          disabled={busy || !viewerIsOwner}
                          aria-label="ربط الطبيب"
                          className="w-full rounded-xl border border-sky-200 bg-sky-50/60 px-3 py-2 text-xs font-bold text-sky-900"
                        >
                          <option value="">
                            {editingUser.isBoundOwner
                              ? "— بلا ربط سريري —"
                              : "— بلا ربط (يرى كل المرضى) —"}
                          </option>
                          {doctorParties.map((doctor) => (
                            <option key={doctor.id} value={doctor.id}>
                              {doctor.name}{specialtyByDoctor.has(doctor.id) ? ` · ${specialtyByDoctor.get(doctor.id)}` : ""}
                            </option>
                          ))}
                        </select>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {editingUser.partyName
                            ? editingUser.isBoundOwner
                              ? `مربوط حاليًا بـ${editingUser.partyName} — الهوية السريرية والإدارية معًا بنفس الدخول`
                              : `مربوط حاليًا بـ${editingUser.partyName} — يرى مرضاه وحالاته فقط`
                            : editingUser.isBoundOwner
                              ? "غير مربوط بجهة طبيب بعد"
                              : "غير مربوط — يرى كل المرضى حتى يُربط"}
                        </p>
                      </div>
                    )}

                    <div>
                      <label className="mb-1 block font-bold text-slate-700">
                        تغيير كلمة المرور (اتركها فارغة إن لم ترغب بتغييرها)
                      </label>
                      <input
                        type="password"
                        value={editForm.newPassword}
                        disabled={!viewerIsOwner}
                        onChange={(e) => setEditForm((c) => ({ ...c, newPassword: e.target.value }))}
                        placeholder="كلمة مرور جديدة (8 أحرف فأكثر)"
                        dir="ltr"
                        autoComplete="new-password"
                        className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}

              {viewerIsOwner && !roleIsChanging && activeEditorTab === "permissions" && (
                <LegacyRoleSettings
                  role={editForm.role}
                  permissions={editForm.permissions}
                  onChange={(permissions) => setEditForm(current => ({ ...current, permissions }))}
                />
              )}

              {/* Tab 3: Commission & Rates Configuration */}
              {activeEditorTab === "commission" && editForm.role === "doctor" && (
                <div className="space-y-4">
                  <p className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                    هذه مسودة إعداد متقدم، وقد تختلف عن سياسة العمولة السارية حاليًا. فتح المسودة أو حفظ البيانات الأساسية لا يغيّر العمولة. يسري التعديل المالي الصريح عند حفظه من وقت الحفظ وفق أساس الاستحقاق.
                  </p>
                  {editForm.legacyServiceRatesReadOnly && (
                    <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">
                      توجد قواعد خدمات قديمة لا يمكن إعادة حفظها بأمان في هذا المحرر حاليًا. الإعدادات المالية للقراءة فقط؛ يمكنك تعديل البيانات الأساسية وحفظها دون تغيير العمولة.
                    </p>
                  )}
                  <fieldset disabled={editForm.legacyServiceRatesReadOnly} aria-label="مسودة العمولة" className="min-w-0 space-y-4 disabled:opacity-70">
                  {/* Calculation Mode */}
                  <div>
                    <label className="mb-1.5 block font-black text-navy-900">
                      طريقة احتساب المستحقات في المسودة
                    </label>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {[
                        { id: "percentage", label: "نسبة عامة موحدة (%)", hint: "نسبة ثابتة على كافة الخدمات والزيارات" },
                        { id: "by_category", label: "نِسب متغيرة حسب التخصص والخدمة", hint: "نسبة مختلفة للتقويم والزراعة والعصب والحشوات..." },
                        { id: "fixed", label: "مبلغ مقطوع ثابت", hint: "مبلغ محدد لكل إجراء أو جلسة علاج" },
                      ].map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() =>
                            setEditForm((c) => ({
                              ...c,
                              commissionConfig: {
                                ...c.commissionConfig,
                                calculationMode: mode.id as CommissionCalculationMode,
                              },
                            }))
                          }
                          className={`rounded-xl border p-3 text-right transition-all ${
                            editForm.commissionConfig.calculationMode === mode.id
                              ? "border-emerald-500 bg-emerald-50/70 font-bold text-emerald-950 shadow-xs"
                              : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                          }`}
                        >
                          <div className="text-xs font-extrabold">{mode.label}</div>
                          <div className="mt-0.5 text-[10px] text-slate-500">{mode.hint}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Mode 1: Uniform Percentage */}
                  {editForm.commissionConfig.calculationMode === "percentage" && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                      <label className="mb-1 block font-bold text-slate-800">النسبة المئوية العامة في المسودة</label>
                      <div className="flex items-center gap-3">
                        <input
                          type="number"
                          step="any"
                          min={0}
                          max={100}
                          value={editForm.commissionConfig.defaultPercent}
                          onInput={(event) => {
                            const defaultPercent = Math.max(0, Math.min(100, Number(event.currentTarget.value) || 0));
                            setEditForm((c) => ({
                              ...c,
                              commissionConfig: { ...c.commissionConfig, defaultPercent },
                            }));
                          }}
                          className="w-28 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-black text-navy-900"
                        />
                        <span className="text-xs text-slate-600">% من الإيراد الصافي</span>
                      </div>
                    </div>
                  )}

                  {/* Mode 2: By Service Category */}
                  {editForm.commissionConfig.calculationMode === "by_category" && (
                    <CommissionCategoryEditor
                      config={editForm.commissionConfig}
                      services={clinicServices}
                      onCategoryChange={(key, percent) => setEditForm((current) => ({
                        ...current,
                        commissionConfig: {
                          ...current.commissionConfig,
                          categoryRates: { ...current.commissionConfig.categoryRates, [key]: percent },
                        },
                      }))}
                      onDefaultPercentChange={(percent) => setEditForm((current) => ({
                        ...current,
                        commissionConfig: { ...current.commissionConfig, defaultPercent: percent },
                      }))}
                    />
                  )}

                  {/* Mode 3: Fixed Amount */}
                  {editForm.commissionConfig.calculationMode === "fixed" && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                      <label className="mb-1 block font-bold text-slate-800">
                        المبلغ المقطوع لكل زيارة / إجراء (بالريال)
                      </label>
                      <div className="flex items-center gap-3">
                        <input
                          type="number"
                          min={0}
                          /* المبلغ يخزّن بوحدات الريال اليمني الصغرى — وهي وحدته
                             الكبرى نفسها؛ الضرب بمئة كان يخزّن مئة ضعف المكتوب. */
                          value={toInputAmount(editForm.commissionConfig.fixedAmountPerVisitMinor || 0, "YER")}
                          onChange={(e) =>
                            setEditForm((c) => ({
                              ...c,
                              commissionConfig: {
                                ...c.commissionConfig,
                                fixedAmountPerVisitMinor: Math.max(0, Number(e.target.value) || 0),
                              },
                            }))
                          }
                          className="w-36 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-black text-navy-900"
                        />
                        <span className="text-xs text-slate-600">ريال يمني</span>
                      </div>
                    </div>
                  )}

                  {/* Section: Custom Service Rates (النسب المخصصة لخدمات وإجراءات معينة كـ التقويم والزراعة) */}
                  <div className="rounded-2xl border-2 border-emerald-500/20 bg-gradient-to-b from-emerald-50/40 via-white to-white p-4.5 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 pb-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600 text-sm text-white shadow-xs">
                            🎯
                          </span>
                          <h4 className="text-sm font-black text-navy-900">
                            نسب خاصة في المسودة لخدمات وإجراءات معينة (مثل التقويم أو الزراعة)
                          </h4>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-600">
                          تمنح هذه النسب استثناءً وأولوية قصوى على النسبة العامة عندما يؤدي الطبيب هذا الإجراء
                          المحدد في الفاتورة.
                        </p>
                      </div>
                      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                        {editForm.legacyServiceRatesReadOnly ? "قواعد قديمة محفوظة" : `${editForm.commissionConfig.customServiceRates?.length || 0} نسب خاصة في المسودة`}
                      </span>
                    </div>

                    {/* Quick Suggestions Chips */}
                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[11px] font-extrabold text-slate-600">
                          ⚡ إضافة سريعة لأشهر الإجراءات التخصصية بنقرة واحدة:
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          { name: "تقويم الأسنان", percent: 35, category: "ortho", icon: "🦷" },
                          { name: "زراعة الأسنان", percent: 35, category: "implant", icon: "🔩" },
                          { name: "ابتسامة هوليوود / فينير", percent: 30, category: "cosmetic", icon: "✨" },
                          { name: "علاج الجذور والعصب بالمجهر", percent: 35, category: "endo", icon: "🔬" },
                          { name: "خلع جراحي لضرس العقل", percent: 35, category: "surgery", icon: "🔪" },
                          { name: "تبييض الأسنان بالليزر", percent: 30, category: "cosmetic", icon: "💎" },
                        ].map((preset) => {
                          const isAlreadyAdded = (editForm.commissionConfig.customServiceRates ?? []).some(
                            (r) => r.serviceName.trim().toLowerCase() === preset.name.toLowerCase(),
                          );
                          return (
                            <button
                              key={preset.name}
                              type="button"
                              onClick={() => {
                                handleAddSpecialRate({
                                  name: preset.name,
                                  percent: preset.percent,
                                  category: preset.category,
                                });
                              }}
                              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all ${
                                isAlreadyAdded
                                  ? "border-emerald-300 bg-emerald-100 text-emerald-900 cursor-default opacity-80"
                                  : "border-slate-200 bg-white text-slate-700 hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-950"
                              }`}
                            >
                              <span>{preset.icon}</span>
                              <span>{preset.name}</span>
                              <span className="rounded bg-slate-100 px-1 py-0.2 text-[10px] font-extrabold text-slate-700">
                                {preset.percent}%
                              </span>
                              {isAlreadyAdded ? (
                                <span className="text-[10px] text-emerald-700 font-extrabold">✓</span>
                              ) : (
                                <span className="text-slate-400">+</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* New Rate Form */}
                    <div className="mt-4 rounded-xl border border-emerald-200/80 bg-emerald-50/30 p-3.5">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="text-xs font-black text-emerald-950">
                          ➕ نموذج تخصيص نسبة لخدمة محددة
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setNewSpecialRate((c) => ({
                                ...c,
                                serviceMode: "from_list",
                                serviceId: null,
                                serviceName: "",
                              }))
                            }
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                              newSpecialRate.serviceMode === "from_list"
                                ? "bg-emerald-600 text-white"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                            }`}
                          >
                            من قائمة المركز
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setNewSpecialRate((c) => ({
                                ...c,
                                serviceMode: "custom_text",
                                serviceId: null,
                                serviceName: "",
                              }))
                            }
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                              newSpecialRate.serviceMode === "custom_text"
                                ? "bg-emerald-600 text-white"
                                : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                            }`}
                          >
                            كتابة إجراء خاص
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                        {/* Service Selection / Text Input */}
                        <div className="sm:col-span-5">
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">
                            اسم الخدمة أو الإجراء
                          </label>
                          {newSpecialRate.serviceMode === "from_list" && clinicServices.length > 0 ? (
                            <select
                              value={newSpecialRate.serviceId ? String(newSpecialRate.serviceId) : ""}
                              onChange={(e) => {
                                const sId = Number(e.target.value);
                                const found = clinicServices.find((s) => s.id === sId);
                                if (found) {
                                  setNewSpecialRate((c) => ({
                                    ...c,
                                    serviceId: found.id,
                                    serviceName: found.name,
                                    category: found.category || c.category,
                                  }));
                                } else {
                                  setNewSpecialRate((c) => ({
                                    ...c,
                                    serviceId: null,
                                    serviceName: "",
                                  }));
                                }
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900"
                            >
                              <option value="">-- اختر خدمة من المركز --</option>
                              {clinicServices.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name} {s.category ? `(${s.category})` : ""}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={newSpecialRate.serviceName}
                              onChange={(e) =>
                                setNewSpecialRate((c) => ({ ...c, serviceName: e.target.value }))
                              }
                              placeholder="مثال: تقويم الأسنان، زراعة الغرسة السويسرية..."
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900 placeholder:text-slate-400"
                            />
                          )}
                        </div>

                        {/* Special Percent Input */}
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">
                            النسبة الخاصة (%)
                          </label>
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              step="any"
                              min={0}
                              max={100}
                              value={newSpecialRate.percent}
                              onChange={(e) =>
                                setNewSpecialRate((c) => ({
                                  ...c,
                                  percent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-xs font-black text-emerald-950"
                            />
                            <span className="text-xs font-bold text-slate-500">%</span>
                          </div>
                        </div>

                        {/* Category Tag */}
                        <div className="sm:col-span-3">
                          <label className="mb-1 block text-[11px] font-bold text-slate-700">
                            التصنيف الطبي
                          </label>
                          <select
                            value={newSpecialRate.category}
                            onChange={(e) =>
                              setNewSpecialRate((c) => ({ ...c, category: e.target.value }))
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-800"
                          >
                            <option value="ortho">🦷 تقويم الأسنان</option>
                            <option value="implant">🔩 زراعة الأسنان</option>
                            <option value="surgery">🔪 جراحة الوجه والفكين</option>
                            <option value="endo">🔬 علاج الجذور والعصب</option>
                            <option value="prostho">👑 تركيبات واستعاضة</option>
                            <option value="cosmetic">✨ تجميل وابتسامة هوليوود</option>
                            <option value="pedo">👶 طب أسنان الأطفال</option>
                            <option value="perio">🛡️ أمراض وجراحة اللثة</option>
                            <option value="restorative">✨ حشوات وترميم</option>
                            <option value="general">📋 خدمات عامة</option>
                          </select>
                        </div>

                        {/* Submit Button */}
                        <div className="flex items-end sm:col-span-2">
                          <button
                            type="button"
                            onClick={() => handleAddSpecialRate()}
                            disabled={!newSpecialRate.serviceName.trim()}
                            className="w-full rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-emerald-700 disabled:opacity-40"
                          >
                            + إضافة النسبة
                          </button>
                        </div>
                      </div>

                      {/* Optional Note */}
                      <div className="mt-2">
                        <input
                          type="text"
                          value={newSpecialRate.note}
                          onChange={(e) =>
                            setNewSpecialRate((c) => ({ ...c, note: e.target.value }))
                          }
                          placeholder="ملاحظات اختيارية (مثال: تشمل جلسات الشد والمتابعة، أو بعد خصم الأدوات)"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 placeholder:text-slate-400"
                        />
                      </div>
                    </div>

                    {/* Active Custom Service Rates Table / List */}
                    <div className="mt-4">
                      <h5 className="mb-2 text-xs font-black text-navy-900">
                        📋 جدول النسب الخاصة في المسودة:
                      </h5>

                      {(!editForm.commissionConfig.customServiceRates ||
                        editForm.commissionConfig.customServiceRates.length === 0) ? (
                        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-5 text-center text-xs text-slate-500">
                          <p className="font-bold text-slate-600">
                            {editForm.legacyServiceRatesReadOnly ? "القواعد القديمة محفوظة، وتعديلها المالي غير متاح حاليًا." : "لا توجد نسب خاصة مضافة في هذه المسودة."}
                          </p>
                          <p className="mt-1 text-[11px] text-slate-400">
                            عند حفظ تعديل مالي صريح، تستخدم المسودة النسبة العامة ({editForm.commissionConfig.defaultPercent}%)
                            أو الأقسام المحددة أعلاه. أضف نسبة خاصة للتقويم أو الزراعة لتطبيقها بدلاً من النسبة العامة.
                          </p>
                        </div>
                      ) : (
                        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
                          <table className="w-full text-right text-xs">
                            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-700">
                              <tr>
                                <th className="p-2.5">الخدمة / الإجراء</th>
                                <th className="p-2.5">التصنيف</th>
                                <th className="p-2.5 text-center">النسبة المخصصة</th>
                                <th className="p-2.5">الفارق عن العامة</th>
                                <th className="p-2.5">ملاحظات</th>
                                <th className="p-2.5 text-center">إجراءات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {editForm.commissionConfig.customServiceRates.map((rate) => {
                                const diff = rate.percent - (editForm.commissionConfig.defaultPercent || 0);
                                return (
                                  <tr key={rate.id} className="hover:bg-slate-50/80">
                                    <td className="p-2.5 font-bold text-navy-900">
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-emerald-700">🎯</span>
                                        <span>{rate.serviceName}</span>
                                      </div>
                                    </td>
                                    <td className="p-2.5">
                                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                                        {rate.category === "ortho"
                                          ? "تقويم أسنان"
                                          : rate.category === "implant"
                                          ? "زراعة أسنان"
                                          : rate.category === "surgery"
                                          ? "جراحة"
                                          : rate.category === "endo"
                                          ? "علاج عصب"
                                          : rate.category === "cosmetic"
                                          ? "تجميل وفينير"
                                          : rate.category === "prostho"
                                          ? "تركيبات"
                                          : rate.category || "عام"}
                                      </span>
                                    </td>
                                    <td className="p-2.5 text-center">
                                      <div className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1">
                                        <input
                                          type="number"
                                          step="any"
                                          min={0}
                                          max={100}
                                          value={rate.percent}
                                          onInput={(event) =>
                                            handleUpdateSpecialRatePercent(
                                              rate.id,
                                              Number(event.currentTarget.value) || 0,
                                            )
                                          }
                                          className="w-12 bg-transparent text-center font-black text-emerald-950 focus:outline-none"
                                        />
                                        <span className="text-[11px] font-extrabold text-emerald-800">%</span>
                                      </div>
                                    </td>
                                    <td className="p-2.5">
                                      {diff > 0 ? (
                                        <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                          +{diff}% أزيد من العامة
                                        </span>
                                      ) : diff < 0 ? (
                                        <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                                          {diff}% أقل من العامة
                                        </span>
                                      ) : (
                                        <span className="text-[10px] text-slate-400">مماثلة للعامة</span>
                                      )}
                                    </td>
                                    <td className="p-2.5 text-[11px] text-slate-500">
                                      {rate.note || "—"}
                                    </td>
                                    <td className="p-2.5 text-center">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleRemoveSpecialRate(
                                            rate.id,
                                            rate.serviceName,
                                            rate.serviceId,
                                          )
                                        }
                                        title="حذف هذه النسبة الخاصة"
                                        className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                                      >
                                        🗑️
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Deduction & Basis Options */}
                  <div className="space-y-2 rounded-xl border border-slate-200 p-4">
                    <h4 className="mb-2 font-black text-navy-900">خيارات الخصم وأساس الصرف</h4>

                    <label className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                      <div>
                        <div className="font-bold text-slate-800">
                          خصم تكلفة المعمل أولاً قبل احتساب نسبة الطبيب
                        </div>
                        <div className="text-[10px] text-slate-400">
                          (إجمالي الفاتورة - تكلفة المعمل) × نسبة الطبيب = الاستحقاق العادل
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={editForm.commissionConfig.deductLabCost}
                        onChange={(e) =>
                          setEditForm((c) => ({
                            ...c,
                            commissionConfig: {
                              ...c.commissionConfig,
                              deductLabCost: e.target.checked,
                            },
                          }))
                        }
                        className="h-4 w-4 rounded accent-brand-blue"
                      />
                    </label>

                    <div className="pt-2">
                      <label className="mb-1.5 block font-bold text-slate-800">أساس احتساب الصرف</label>
                      <div className="flex flex-wrap gap-2">
                        {[
                          { id: "collected_cash", label: "على التحصيل الفعلي فقط (الافتراضي العادل)", hint: "لا عمولة على فاتورة لم تُحصّل" },
                          { id: "invoiced", label: "على إجمالي الفواتير الصادرة", hint: "يُحسب الاستحقاق بمجرد إصدار الفاتورة" },
                        ].map((b) => (
                          <button
                            key={b.id}
                            type="button"
                            onClick={() =>
                              setEditForm((c) => ({
                                ...c,
                                commissionConfig: {
                                  ...c.commissionConfig,
                                  basis: b.id as "collected_cash" | "invoiced",
                                },
                              }))
                            }
                            className={`flex-1 rounded-xl border p-2.5 text-right text-xs ${
                              editForm.commissionConfig.basis === b.id
                                ? "border-emerald-500 bg-emerald-50 font-bold text-emerald-950"
                                : "border-slate-200 bg-white text-slate-600"
                            }`}
                          >
                            <div>{b.label}</div>
                            <div className="text-[10px] text-slate-400">{b.hint}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  </fieldset>
                </div>
              )}
              {permissionChanges.length > 0 && (
                <section aria-label="مراجعة تغييرات الأذونات" className="mx-4 my-3 rounded-xl border border-blue-200 bg-blue-50 p-3">
                  <h3 className="font-black text-navy-900">مراجعة تغييرات الأذونات قبل الحفظ</h3>
                  <p className="mt-1 text-xs text-slate-700">هذه معاينة للأذونات المحددة في النموذج. لا تتغير الصلاحيات قبل الحفظ وقبول الخادم.</p>
                  <ul className="mt-2 space-y-1 text-xs">
                    {permissionChanges.map(({ key, label, group, next }) => (
                      <li key={key} className="flex flex-wrap items-center justify-between gap-1 rounded-lg bg-white px-2.5 py-2 text-slate-800">
                        <span>{group}: {label}</span>
                        <span className={next ? "font-bold text-emerald-800" : "font-bold text-rose-800"}>{next ? "منح" : "سحب"}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {roleIsChanging && (
                <p className="mx-4 my-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  تغيير الدور قد يبدّل الأذونات الافتراضية. قائمة المنح والسحب الفردي لا تقارن بين دورين مختلفين.
                </p>
              )}
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between border-t border-slate-200 p-4">
              <button
                type="button"
                onClick={closeEditor}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
              >
                إغلاق
              </button>
              <button
                type="button"
                onClick={handleSaveEdit}
                disabled={busy}
                className="rounded-xl bg-brand-blue px-6 py-2 text-xs font-extrabold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
              >
                {busy ? "جارٍ الحفظ..." : "حفظ التغييرات"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
