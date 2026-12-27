import type { Dispatch, SetStateAction } from "react";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/roles";
import {
  PRESET_BRANCHES,
  PRESET_SPECIALTIES,
  parseDoctorPermissions,
} from "@/lib/doctor-permissions";
import {
  EMPTY_SPECIAL_RATE,
  type DoctorParty,
  type EditUserFormState,
  type EditorTab,
  type SpecialRateDraft,
  type StaffAccount,
} from "./types";

export interface EditUserBasicTabProps {
  editingUser: StaffAccount;
  editForm: EditUserFormState;
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>;
  setNewSpecialRate: Dispatch<SetStateAction<SpecialRateDraft>>;
  setActiveEditorTab: Dispatch<SetStateAction<EditorTab>>;
  canEditOwnerSpecialty: boolean;
  viewerIsOwner: boolean;
  busy: boolean;
  focusPassword: boolean;
  doctorParties: DoctorParty[];
  specialtyByDoctor: ReadonlyMap<number, string>;
  onLinkDoctorParty: (partyId: number | null) => void;
}

export function renderEditUserBasicTab({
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
}: EditUserBasicTabProps) {
  return (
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
            onChange={(e) => {
              const role = e.target.value as Role;
              setEditForm((current) =>
                current.role === role
                  ? current
                  : {
                      ...current,
                      role,
                      permissions:
                        role === "reception" || current.role === "reception"
                          ? parseDoctorPermissions(role === editingUser.role ? editingUser.permissions : null, role)
                          : current.permissions,
                      commissionConfig: current.commissionBaseline,
                    },
              );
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
              onChange={(e) => onLinkDoctorParty(e.target.value ? Number(e.target.value) : null)}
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
                  {doctor.name}
                  {specialtyByDoctor.has(doctor.id) ? ` · ${specialtyByDoctor.get(doctor.id)}` : ""}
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
          <label htmlFor="staff-new-password" className="mb-1 block font-bold text-slate-700">
            تغيير كلمة المرور (اتركها فارغة إن لم ترغب بتغييرها)
          </label>
          <input
            type="password"
            id="staff-new-password"
            autoFocus={focusPassword}
            value={editForm.newPassword}
            onChange={(e) => setEditForm((c) => ({ ...c, newPassword: e.target.value }))}
            placeholder="كلمة مرور جديدة (8 أحرف فأكثر)"
            dir="ltr"
            autoComplete="new-password"
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs"
          />
        </div>
      </div>
    </div>
  );
}
