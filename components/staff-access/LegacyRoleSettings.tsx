import { financeAccessFor, type FinanceAccess } from "@/lib/finance-permissions";
import type { DoctorPermissions } from "@/lib/doctor-permissions";
import type { Role } from "@/lib/roles";

const doctorFields = [
  ["canViewAllPatients", "عرض ملفات بقية أطباء المركز"],
  ["canAddPatient", "إضافة مريض"],
  ["canEditPatient", "تعديل بيانات مرضاي"],
  ["canViewPlans", "عرض خطط العلاج"],
  ["canEditPlans", "تعديل خطط العلاج"],
  ["canViewAllAppointments", "عرض مواعيد بقية الأطباء"],
  ["canViewExpenses", "عرض مصروفات المركز"],
  ["canViewClinicProfits", "عرض أرباح المركز"],
  ["canViewOtherDoctorsAccounts", "عرض حسابات الأطباء الآخرين"],
  ["canViewOwnCommissions", "عرض مستحقاتي"],
  ["canViewServicePrices", "عرض أسعار الخدمات"],
  ["canViewCashDrawer", "عرض الصندوق والورديات"],
  ["canUseAiChat", "استخدام المساعد الذكي"],
] as const satisfies ReadonlyArray<readonly [keyof DoctorPermissions, string]>;
const cashierFields = [
  ["operateShift", "فتح وإغلاق الوردية"],
  ["createExpenses", "تسجيل المصروفات"],
] as const;
const accountantFields = [
  ["viewSuppliers", "عرض الموردين والمختبرات"],
  ["viewCommissions", "عرض العمولات"],
  ["viewReconciliation", "عرض المطابقة المالية"],
] as const;

/** The original account editor retains role-specific controls outside the individual action catalogue. */
export function LegacyRoleSettings({
  role,
  permissions,
  onChange,
}: {
  role: Role;
  permissions: DoctorPermissions;
  onChange: (permissions: DoctorPermissions) => void;
}) {
  const field = (key: string, label: string, checked: boolean, update: (value: boolean) => void) => (
    <label
      key={key}
      className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-navy-800"
    >
      {label}
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => update(event.target.checked)}
        className="h-5 w-5 shrink-0 accent-navy-800"
      />
    </label>
  );
  const access = financeAccessFor(role, permissions.financeAccess);
  return (
    <fieldset className="space-y-3">
      <legend className="text-base font-bold text-navy-900">إعدادات الدور الإضافية</legend>
      <p className="text-sm text-slate-700">
        هذه إعدادات خاصة بدور الحساب. تُدار الإجراءات الفردية وحدود التفويض من الطاقم والصلاحيات.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {role === "doctor" &&
          doctorFields.map(([key, label]) =>
            field(key, label, permissions[key] === true, (value) =>
              onChange({ ...permissions, [key]: value }),
            ),
          )}
        {role === "reception" &&
          field("canUseAiChat", "استخدام المساعد الذكي", permissions.canUseAiChat, (value) =>
            onChange({ ...permissions, canUseAiChat: value }),
          )}
        {(role === "cashier" || role === "accountant") &&
          (role === "cashier" ? cashierFields : accountantFields).map(([key, label]) =>
            field(key, label, access[key], (value) =>
              onChange({
                ...permissions,
                financeAccess: { ...access, [key]: value } satisfies FinanceAccess,
              }),
            ),
          )}
      </div>
    </fieldset>
  );
}
