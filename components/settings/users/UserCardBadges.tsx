import {
  isDoctorFinancialHidden,
  type DoctorCommissionConfig,
  type DoctorPermissions,
} from "@/lib/doctor-permissions";
import type { StaffAccount } from "./types";

export function renderUserRoleBadges(
  user: StaffAccount,
  comm: DoctorCommissionConfig,
  perms: DoctorPermissions,
) {
  const isDoctor = user.role === "doctor";

  if (isDoctor) {
    return (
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

        <div className="rounded-xl border border-slate-100 bg-slate-50 px-3 py-1.5 text-right">
          <div className="text-[10px] font-bold text-slate-500">نطاق رؤية المرضى</div>
          <div className="text-xs font-black text-slate-700">
            {perms.canViewAllPatients ? "👁️ جميع المرضى" : "🔒 مرضاه فقط"}
          </div>
        </div>

        <div className="rounded-xl border border-amber-100 bg-amber-50/70 px-3 py-1.5 text-right">
          <div className="text-[10px] font-bold text-amber-800">الرؤية المالية</div>
          <div className="text-xs font-black">
            {isDoctorFinancialHidden(perms, user.role) ? (
              <span className="text-amber-900">🔒 مالية مخفية (مستحقاته فقط)</span>
            ) : (
              <span className="text-blue-900">👁️ إيرادات المركز</span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3 py-1.5 text-right">
          <div className="text-[10px] font-bold text-indigo-800">المساعد الذكي</div>
          <div className="text-xs font-black text-indigo-950">
            {perms.canUseAiChat ? "🤖 مفعّل" : "🔒 محجوب"}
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
    );
  }

  if (user.role === "reception") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 px-3 py-1.5 text-right">
          <div className="text-[10px] font-bold text-indigo-800">المساعد الذكي</div>
          <div className="text-xs font-black text-indigo-950">
            {perms.canUseAiChat ? "🤖 مفعّل" : "🔒 محجوب"}
          </div>
        </div>
      </div>
    );
  }

  return null;
}
