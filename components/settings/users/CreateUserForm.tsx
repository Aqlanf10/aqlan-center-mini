import type { Dispatch, FormEvent, SetStateAction } from "react";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/roles";
import { PRESET_BRANCHES, PRESET_SPECIALTIES } from "@/lib/doctor-permissions";
import type { CreateUserFormState } from "./types";

export interface CreateUserFormProps {
  createForm: CreateUserFormState;
  setCreateForm: Dispatch<SetStateAction<CreateUserFormState>>;
  busy: boolean;
  onSubmit: (e: FormEvent) => void;
  onCancel: () => void;
}

export function renderCreateUserForm({
  createForm,
  setCreateForm,
  busy,
  onSubmit,
  onCancel,
}: CreateUserFormProps) {
  return (
    <form
      onSubmit={onSubmit}
      className="mb-6 rounded-2xl border-2 border-brand-blue/40 bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
        <h2 className="text-sm font-black text-navy-900">إنشاء حساب مستخدم جديد</h2>
        <button
          type="button"
          onClick={onCancel}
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
                    setCreateForm((c) => ({
                      ...c,
                      defaultPercent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                    }))
                  }
                  className="w-24 rounded-xl border border-slate-200 px-3 py-2 text-xs font-bold"
                />
                <span className="text-xs text-slate-500">% من التحصيل الفعلي</span>
              </div>
            </div>

            {/* Scope selector for new doctor */}
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 sm:col-span-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm">🛡️</span>
                  <span className="text-xs font-black text-amber-950">نظام الرؤية المالية (المالية المخفية)</span>
                </div>
                <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">
                  {createForm.financialScope === "own_commissions_only" ? "🔒 وضع المالية المخفية (موصى به)" : "👁️ كشف مالية المركز"}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-amber-800">
                يحدد ما إذا كان الطبيب يرى إيرادات المركز أو مستحقاته الشخصية فقط، مع إخفاء أسعار التكلفة للمواد وفواتير المعامل والمصروفات والأرباح افتراضياً.
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCreateForm((c) => ({ ...c, financialScope: "own_commissions_only" }))}
                  className={`flex-1 rounded-xl border p-2.5 text-right transition-all ${
                    createForm.financialScope === "own_commissions_only"
                      ? "border-amber-600 bg-white text-amber-950 shadow-xs ring-2 ring-amber-500/20"
                      : "border-amber-200 bg-amber-50/50 text-slate-600 hover:bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black">🔒 مستحقاته الشخصية فقط (الافتراضي)</span>
                    {createForm.financialScope === "own_commissions_only" && (
                      <span className="text-[10px] font-bold text-amber-700">✓ مفعّل</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] text-slate-500">
                    إخفاء إيرادات المركز وأسعار التكلفة والمصروفات والأرباح العامة تماماً عن الطبيب
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setCreateForm((c) => ({ ...c, financialScope: "clinic_and_own" }))}
                  className={`flex-1 rounded-xl border p-2.5 text-right transition-all ${
                    createForm.financialScope === "clinic_and_own"
                      ? "border-blue-600 bg-white text-blue-950 shadow-xs ring-2 ring-blue-500/20"
                      : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black">👁️ كشف إيرادات ومالية المركز</span>
                    {createForm.financialScope === "clinic_and_own" && (
                      <span className="text-[10px] font-bold text-blue-700">✓ مفعّل</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[10px] text-slate-500">
                    كشف إيرادات المركز والتقارير التنفيذية (للأطباء الشركاء أو المشرفين الإداريين)
                  </p>
                </button>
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
          onClick={onCancel}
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
  );
}
