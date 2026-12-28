import type { Dispatch, SetStateAction } from "react";
import { ROLE_LABEL } from "@/lib/roles";
import type { StaffPermissionChange } from "@/lib/staff-permission-review";
import { renderEditUserBasicTab } from "./EditUserBasicTab";
import { renderStaffRolePermissionsTab } from "./StaffRolePermissionsTab";
import { renderDoctorPermissionsTab } from "./DoctorPermissionsTab";
import { renderDoctorCommissionTab } from "./DoctorCommissionTab";
import {
  isFinanceStaff,
  type ClinicServiceItem,
  type DoctorParty,
  type EditUserFormState,
  type EditorTab,
  type SpecialRateDraft,
  type StaffAccount,
} from "./types";

export interface EditUserModalProps {
  editingUser: StaffAccount;
  editForm: EditUserFormState;
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>;
  activeEditorTab: EditorTab;
  setActiveEditorTab: Dispatch<SetStateAction<EditorTab>>;
  newSpecialRate: SpecialRateDraft;
  setNewSpecialRate: Dispatch<SetStateAction<SpecialRateDraft>>;
  clinicServices: ClinicServiceItem[];
  doctorParties: DoctorParty[];
  specialtyByDoctor: ReadonlyMap<number, string>;
  canEditOwnerSpecialty: boolean;
  viewerIsOwner: boolean;
  busy: boolean;
  focusPassword: boolean;
  error: string | null;
  roleIsChanging: boolean;
  separateRoleTransition: boolean;
  permissionChanges: StaffPermissionChange[];
  onClose: () => void;
  onSave: () => void;
  onLinkDoctorParty: (partyId: number | null) => void;
  onOpenPermissionsWorkspace: (user: StaffAccount) => void;
  onAddSpecialRate: (override?: {
    name: string;
    percent: number;
    category?: string;
    serviceId?: number;
  }) => void;
  onRemoveSpecialRate: (rateId: string, serviceName: string, serviceId?: number) => void;
  onUpdateSpecialRatePercent: (rateId: string, newPercent: number) => void;
}

export function renderEditUserModal({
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
  onClose,
  onSave,
  onLinkDoctorParty,
  onOpenPermissionsWorkspace,
  onAddSpecialRate,
  onRemoveSpecialRate,
  onUpdateSpecialRatePercent,
}: EditUserModalProps) {
  return (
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
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            ✕
          </button>
        </div>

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
          {(editForm.role === "doctor" ||
            editForm.role === "reception" ||
            editForm.role === "cashier" ||
            editForm.role === "accountant" ||
            (editForm.role === "admin" && viewerIsOwner)) && (
            <button
              onClick={() => setActiveEditorTab("permissions")}
              className={`border-b-2 px-4 py-2.5 text-xs font-bold transition-all ${
                activeEditorTab === "permissions"
                  ? "border-brand-blue text-brand-blue"
                  : "border-transparent text-slate-500 hover:text-slate-900"
              }`}
            >
              🔒 الصلاحيات والخصوصية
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
          {activeEditorTab === "basic" &&
            renderEditUserBasicTab({
              editingUser,
              editForm,
              setEditForm,
              setNewSpecialRate,
              setActiveEditorTab,
              canEditOwnerSpecialty,
              viewerIsOwner,
              busy,
              focusPassword,
              doctorParties,
              specialtyByDoctor,
              onLinkDoctorParty,
            })}

          {/* Tab 2: Permissions Matrix */}
          {separateRoleTransition && activeEditorTab !== "basic" && (
            <p role="status" className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-blue-900">
              احفظ الدور الجديد أولًا، ثم افتح الحساب من جديد لضبط الصلاحيات أو إعدادات العمولة.
            </p>
          )}
          {activeEditorTab === "permissions" &&
            !separateRoleTransition &&
            (isFinanceStaff(editForm.role) || editForm.role === "reception" || editForm.role === "admin") &&
            renderStaffRolePermissionsTab({
              editingUser,
              editForm,
              setEditForm,
              viewerIsOwner,
              onOpenPermissionsWorkspace,
            })}
          {activeEditorTab === "permissions" &&
            !separateRoleTransition &&
            editForm.role === "doctor" &&
            renderDoctorPermissionsTab({
              editForm,
              setEditForm,
            })}

          {/* Tab 3: Commission & Rates Configuration */}
          {activeEditorTab === "commission" &&
            !separateRoleTransition &&
            editForm.role === "doctor" &&
            renderDoctorCommissionTab({
              editForm,
              setEditForm,
              clinicServices,
              newSpecialRate,
              setNewSpecialRate,
              onAddSpecialRate,
              onRemoveSpecialRate,
              onUpdateSpecialRatePercent,
            })}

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

        {error && <p role="alert" className="mx-4 mt-2 rounded-xl bg-rose-50 p-3 text-xs font-bold text-rose-900">{error}</p>}
        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 p-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            إغلاق
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={busy}
            className="rounded-xl bg-brand-blue px-6 py-2 text-xs font-extrabold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "جارٍ الحفظ..." : "حفظ التغييرات والصلاحيات"}
          </button>
        </div>
      </div>
    </div>
  );
}
