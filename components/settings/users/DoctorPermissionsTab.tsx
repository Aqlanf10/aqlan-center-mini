import type { Dispatch, SetStateAction } from "react";
import {
  DEFAULT_DOCTOR_PERMISSIONS,
  type DoctorPermissions,
} from "@/lib/doctor-permissions";
import type { EditUserFormState } from "./types";

type BooleanDoctorPermKey = NonNullable<
  {
    [K in keyof DoctorPermissions]: DoctorPermissions[K] extends boolean | undefined ? K : never;
  }[keyof DoctorPermissions]
>;

interface ToggleRowConfig {
  permKey: BooleanDoctorPermKey;
  title: string;
  description: string;
  onBadge: string;
  offBadge: string;
  invert?: boolean;
  compact?: boolean;
  activeBorderClass: string;
  inactiveBorderClass?: string;
  onBadgeClass: string;
  offBadgeClass: string;
  switchOnClass: string;
}

function renderPermissionToggleRow(
  permissions: DoctorPermissions,
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>,
  cfg: ToggleRowConfig,
) {
  const rawValue = Boolean(permissions[cfg.permKey]);
  const isOn = cfg.invert ? !rawValue : rawValue;
  const toggle = () =>
    setEditForm((c) => ({
      ...c,
      permissions: { ...c.permissions, [cfg.permKey]: !c.permissions[cfg.permKey] },
    }));

  const inactiveBorder = cfg.inactiveBorderClass ?? "border-slate-200 bg-slate-50/40 hover:bg-slate-50";

  return (
    <div
      key={cfg.permKey}
      role="button"
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          toggle();
        }
      }}
      className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border ${
        cfg.compact ? "p-2.5" : "p-3"
      } transition-all ${isOn ? cfg.activeBorderClass : inactiveBorder}`}
    >
      <div>
        <div className="flex items-center gap-2">
          <span
            className={
              cfg.compact ? "text-xs font-bold text-slate-800" : "text-xs font-black text-slate-900"
            }
          >
            {cfg.title}
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[9px] font-extrabold ${
              isOn ? cfg.onBadgeClass : cfg.offBadgeClass
            }`}
          >
            {isOn ? cfg.onBadge : cfg.offBadge}
          </span>
        </div>
        <p
          className={
            cfg.compact
              ? "mt-0.5 text-[10px] text-slate-400"
              : "mt-0.5 text-[11px] leading-relaxed text-slate-500"
          }
        >
          {cfg.description}
        </p>
      </div>
      <div
        role="switch"
        aria-checked={isOn}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${
          isOn ? cfg.switchOnClass : "bg-slate-300"
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
            isOn ? "translate-x-0 -translate-x-5" : "translate-x-0"
          }`}
        />
      </div>
    </div>
  );
}

const PATIENT_TOGGLES: ToggleRowConfig[] = [
  {
    permKey: "canViewAllPatients",
    title: "رؤية جميع مرضى المركز (للاستشاريين وحالات الطوارئ)",
    description: "إيقافها يحجب الطبيب عن فتح أو استعراض أي ملف مريض لم يُعيّن له أو لم يقم بعلاجه شخصياً.",
    onBadge: "✓ كافة المرضى",
    offBadge: "🔒 مرضاه فقط (محمي)",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-amber-100 text-amber-800",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canAddPatient",
    title: "إضافة وفتح ملف مريض جديد",
    description: "تمكين الطبيب من إنشاء ملف جديد لمريض على النظام من داخل العيادة.",
    onBadge: "✓ مسموح",
    offBadge: "✕ معطّل",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-emerald-100 text-emerald-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-emerald-600",
  },
  {
    permKey: "canEditPatient",
    title: "تعديل بيانات المرضى الأساسية",
    description: "السماح للطبيب بتعديل الهاتف أو العنوان أو التاريخ المرضي لمرضاه.",
    onBadge: "✓ مسموح",
    offBadge: "✕ معطّل",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-emerald-100 text-emerald-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-emerald-600",
  },
];

const CLINICAL_TOGGLES: ToggleRowConfig[] = [
  {
    permKey: "canViewPlans",
    title: "عرض واستعراض خطط العلاج",
    description: "استعراض خطط المعالجة السابقة والجارية لمرضاه.",
    onBadge: "✓ مفعّل",
    offBadge: "✕ محجوب",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canEditPlans",
    title: "إنشاء وتعديل بنود خطة العلاج",
    description: "إضافة إجراءات وبنود سنية وجلسات علاجية وحفظ الخطة للمريض.",
    onBadge: "✓ مسموح",
    offBadge: "✕ معطّل",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-emerald-100 text-emerald-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-emerald-600",
  },
  {
    permKey: "canViewXrays",
    title: "استعراض صور وأشعة المرضى",
    description: "فتح صور البانوراما والأشعة الذروية والمستندات الطبية.",
    onBadge: "✓ مفعّل",
    offBadge: "✕ محجوب",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canUploadXrays",
    title: "رفع وإدارة الأشعة والملفات السريرية",
    description: "إمكانية رفع ملفات أشعة جديدة وصور فموية لملف المريض.",
    onBadge: "✓ مسموح",
    offBadge: "✕ معطّل",
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-emerald-100 text-emerald-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-emerald-600",
  },
];

const APPOINTMENT_TOGGLE: ToggleRowConfig = {
  permKey: "canViewAllAppointments",
  title: "استعراض جدول المركز بالكامل (بدل مواعيده الخاصة فقط)",
  description: "إيقافها يحصر شاشة المواعيد على مواعيد هذا الطبيب فقط ويخفي جدول الأطباء الآخرين.",
  onBadge: "✓ جدول المركز كاملاً",
  offBadge: "🔒 مواعيده فقط",
  activeBorderClass: "border-blue-300 bg-blue-50/50",
  onBadgeClass: "bg-blue-100 text-blue-800",
  offBadgeClass: "bg-amber-100 text-amber-800",
  switchOnClass: "bg-blue-600",
};

const FINANCE_PRIVACY_TOGGLES: ToggleRowConfig[] = [
  {
    permKey: "canViewCostPrices",
    title: "أسعار التكلفة للمواد والمستلزمات وفواتير المعامل",
    description: "تمنع الطبيب من معرفة تكلفة شراء الحشوات والزرعات وفواتير المختبرات",
    onBadge: "🔒 مخفية عن الطبيب",
    offBadge: "👁️ مكشوفة",
    invert: true,
    compact: true,
    activeBorderClass: "border-amber-300 bg-amber-50/40",
    onBadgeClass: "bg-amber-100 text-amber-800",
    offBadgeClass: "bg-blue-100 text-blue-800",
    switchOnClass: "bg-amber-600",
  },
  {
    permKey: "canViewExpenses",
    title: "المصروفات العامة وبنود الصرف والتشغيل",
    description: "حجب فواتير الإيجار والكهرباء والرواتب والمصروفات النثرية للمركز",
    onBadge: "🔒 مخفية عن الطبيب",
    offBadge: "👁️ مكشوفة",
    invert: true,
    compact: true,
    activeBorderClass: "border-amber-300 bg-amber-50/40",
    onBadgeClass: "bg-amber-100 text-amber-800",
    offBadgeClass: "bg-blue-100 text-blue-800",
    switchOnClass: "bg-amber-600",
  },
  {
    permKey: "canViewClinicProfits",
    title: "الأرباح العامة وصافي الدخل ومؤشرات الإدارة",
    description: "حجب لوحة قيادة الأرباح والتقارير التنفيذية الإجمالية للمركز",
    onBadge: "🔒 مخفية عن الطبيب",
    offBadge: "👁️ مكشوفة",
    invert: true,
    compact: true,
    activeBorderClass: "border-amber-300 bg-amber-50/40",
    onBadgeClass: "bg-amber-100 text-amber-800",
    offBadgeClass: "bg-blue-100 text-blue-800",
    switchOnClass: "bg-amber-600",
  },
  {
    permKey: "canViewOtherDoctorsAccounts",
    title: "حسابات وأتعاب الأطباء الآخرين في المركز",
    description: "لا يرى الطبيب سوى عمولاته ومستحقاته الشخصية فقط",
    onBadge: "🔒 مخفية عن الطبيب",
    offBadge: "👁️ مكشوفة",
    invert: true,
    compact: true,
    activeBorderClass: "border-amber-300 bg-amber-50/40",
    onBadgeClass: "bg-amber-100 text-amber-800",
    offBadgeClass: "bg-blue-100 text-blue-800",
    switchOnClass: "bg-amber-600",
  },
  {
    permKey: "canViewOwnCommissions",
    title: "الاطلاع على مستحقاته وعمولاته الشخصية وتقارير أتعابه",
    description: "تمكين الطبيب من مراجعة كشف حساب أتعابه وجدول عمولاته لحالاته المعالجة",
    onBadge: "✓ مفعّل",
    offBadge: "✕ معطّل",
    compact: true,
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canViewServicePrices",
    title: "الاطلاع على لائحة أسعار الخدمات الرسمية",
    description: "معرفة الأسعار المعتمدة للخدمات والإجراءات السنية في الدليل",
    onBadge: "✓ مفعّل",
    offBadge: "✕ معطّل",
    compact: true,
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canViewPatientPayments",
    title: "الاطلاع على مدفوعات وفواتير المرضى وسجل الحساب",
    description: "كشف سندات القبض والدفعات المسددة والمتبقية على ملف المريض",
    onBadge: "✓ مفعّل",
    offBadge: "✕ معطّل",
    compact: true,
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
  {
    permKey: "canViewCashDrawer",
    title: "استعراض الصندوق والورديات اليومية",
    description: "السماح بمشاهدة مبالغ الصندوق والورديات وحركات النقد",
    onBadge: "✓ مفعّل",
    offBadge: "✕ معطّل",
    compact: true,
    activeBorderClass: "border-blue-300 bg-blue-50/50",
    onBadgeClass: "bg-blue-100 text-blue-800",
    offBadgeClass: "bg-slate-200 text-slate-600",
    switchOnClass: "bg-blue-600",
  },
];

const AI_CHAT_TOGGLE: ToggleRowConfig = {
  permKey: "canUseAiChat",
  title: "استخدام المساعد الذكي وبوت الاستشارات السريرية والإدارية",
  description:
    "يمكّن المستخدم من فتح المساعد الذكي واستشارته في بروتوكولات العلاج، دليل الأدوية والجرعات، توجيهات التقويم، والسياسات التشغيلية.",
  onBadge: "✓ مفعّل",
  offBadge: "✕ محجوب",
  activeBorderClass: "border-indigo-300 bg-white",
  inactiveBorderClass: "border-slate-200 bg-slate-50/60 hover:bg-slate-50",
  onBadgeClass: "bg-indigo-100 text-indigo-800",
  offBadgeClass: "bg-slate-200 text-slate-600",
  switchOnClass: "bg-indigo-600",
};

export interface DoctorPermissionsTabProps {
  editForm: EditUserFormState;
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>;
}

export function renderDoctorPermissionsTab({
  editForm,
  setEditForm,
}: DoctorPermissionsTabProps) {
  const { permissions } = editForm;
  const isHiddenFinanceActive =
    permissions.financialScope === "own_commissions_only" &&
    !permissions.canViewClinicRevenue &&
    !permissions.canViewClinicFinance;
  const isClinicFinanceActive =
    permissions.financialScope === "clinic_and_own" ||
    permissions.canViewClinicRevenue ||
    permissions.canViewClinicFinance;

  return (
    <div className="space-y-4">
      {/* Security Notice */}
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-blue-900 shadow-xs">
        <div className="flex items-start gap-2.5">
          <span className="text-lg">🛡️</span>
          <div>
            <p className="text-xs font-black text-blue-950">قاعدة الأمان الافتراضية والتحكم بالصلاحيات:</p>
            <p className="mt-1 text-[11px] leading-relaxed text-blue-800">
              يرى الطبيب تلقائيًا مرضاه وحالاته ومواعيده الخاصة فقط. لا يستطيع فتح ملف مريض آخر أو الاطلاع على المالية العامة أو عمولات زملائه إلا إذا فُعّلت له صراحة هنا من قبل الإدارة. يتم تطبيق كافة القيود على مستوى الخادم لمنع الوصول غير المصرح به.
            </p>
          </div>
        </div>
      </div>

      {/* Preset Fast Configurations */}
      <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
        <div className="mb-2 text-xs font-black text-slate-800">⚡ قوالب جاهزة لضبط الصلاحيات بنقرة واحدة:</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => {
              setEditForm((c) => ({
                ...c,
                permissions: {
                  ...DEFAULT_DOCTOR_PERMISSIONS,
                },
              }));
            }}
            className="rounded-lg border border-slate-200 bg-white p-2 text-right transition-all hover:border-brand-blue hover:bg-blue-50/30"
          >
            <div className="text-[11px] font-black text-slate-800">🛡️ الوضع القياسي الآمن</div>
            <div className="mt-0.5 text-[9px] text-slate-500">مرضاه فقط + مالية مخفية</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setEditForm((c) => ({
                ...c,
                permissions: {
                  ...c.permissions,
                  canViewAllPatients: true,
                  canAddPatient: true,
                  canEditPatient: true,
                  canDeletePatient: false,
                  canViewPlans: true,
                  canEditPlans: true,
                  canViewXrays: true,
                  canUploadXrays: true,
                  canViewAllAppointments: true,
                  financialScope: "own_commissions_only",
                  canViewCostPrices: false,
                  canViewExpenses: false,
                  canViewClinicProfits: false,
                  canViewOtherDoctorsAccounts: false,
                  canViewClinicRevenue: false,
                  canViewClinicFinance: false,
                  canViewOwnCommissions: true,
                  canViewCashDrawer: false,
                  canViewServicePrices: true,
                  canViewPatientPayments: true,
                },
              }));
            }}
            className="rounded-lg border border-slate-200 bg-white p-2 text-right transition-all hover:border-brand-blue hover:bg-blue-50/30"
          >
            <div className="text-[11px] font-black text-slate-800">👑 استشاري / مشرف</div>
            <div className="mt-0.5 text-[9px] text-slate-500">كل المرضى + جدول كامل</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setEditForm((c) => ({
                ...c,
                permissions: {
                  ...c.permissions,
                  canViewAllPatients: true,
                  canAddPatient: true,
                  canEditPatient: true,
                  canDeletePatient: false,
                  canViewPlans: true,
                  canEditPlans: true,
                  canViewXrays: true,
                  canUploadXrays: true,
                  canViewAllAppointments: true,
                  financialScope: "clinic_and_own",
                  canViewCostPrices: true,
                  canViewExpenses: true,
                  canViewClinicProfits: true,
                  canViewOtherDoctorsAccounts: true,
                  canViewClinicRevenue: true,
                  canViewClinicFinance: true,
                  canViewOwnCommissions: true,
                  canViewCashDrawer: true,
                  canViewServicePrices: true,
                  canViewPatientPayments: true,
                },
              }));
            }}
            className="rounded-lg border border-slate-200 bg-white p-2 text-right transition-all hover:border-brand-blue hover:bg-blue-50/30"
          >
            <div className="text-[11px] font-black text-slate-800">💼 طبيب شريك</div>
            <div className="mt-0.5 text-[9px] text-slate-500">صلاحيات ومالية شاملة</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setEditForm((c) => ({
                ...c,
                permissions: {
                  ...c.permissions,
                  canViewAllPatients: false,
                  canAddPatient: false,
                  canEditPatient: false,
                  canDeletePatient: false,
                  canViewPlans: true,
                  canEditPlans: false,
                  canViewXrays: true,
                  canUploadXrays: false,
                  canViewAllAppointments: false,
                  financialScope: "own_commissions_only",
                  canViewCostPrices: false,
                  canViewExpenses: false,
                  canViewClinicProfits: false,
                  canViewOtherDoctorsAccounts: false,
                  canViewClinicRevenue: false,
                  canViewClinicFinance: false,
                  canViewOwnCommissions: false,
                  canViewCashDrawer: false,
                  canViewServicePrices: false,
                  canViewPatientPayments: false,
                },
              }));
            }}
            className="rounded-lg border border-slate-200 bg-white p-2 text-right transition-all hover:border-slate-400 hover:bg-slate-100"
          >
            <div className="text-[11px] font-black text-slate-700">🔒 مقيد سريرياً</div>
            <div className="mt-0.5 text-[9px] text-slate-500">معاينة فقط بدون تعديل</div>
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {/* Section 1: Patients & Records */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <h4 className="mb-3 flex items-center gap-2 text-xs font-black text-navy-900">
            <span>👥</span>
            <span>ملفات وسجلات المرضى</span>
          </h4>
          <div className="space-y-2.5">
            {PATIENT_TOGGLES.map((cfg) => renderPermissionToggleRow(permissions, setEditForm, cfg))}
          </div>
        </div>

        {/* Section 2: Clinical Plans & Radiographs */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <h4 className="mb-3 flex items-center gap-2 text-xs font-black text-navy-900">
            <span>🦷</span>
            <span>الخطط العلاجية والأشعة السنية</span>
          </h4>
          <div className="space-y-2.5">
            {CLINICAL_TOGGLES.map((cfg) => renderPermissionToggleRow(permissions, setEditForm, cfg))}
          </div>
        </div>

        {/* Section 3: Appointments & Scheduling */}
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <h4 className="mb-3 flex items-center gap-2 text-xs font-black text-navy-900">
            <span>📅</span>
            <span>المواعيد والجدول الزمني</span>
          </h4>
          <div>{renderPermissionToggleRow(permissions, setEditForm, APPOINTMENT_TOGGLE)}</div>
        </div>

        {/* Section 4: Dedicated Hidden Finance & Privacy Policy */}
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/60 p-4 shadow-xs">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h4 className="flex items-center gap-1.5 text-xs font-black text-amber-950">
                <span>🛡️</span>
                <span>ميزة «المالية المخفية» للأطباء</span>
              </h4>
              <p className="mt-1 text-[11px] leading-relaxed text-amber-800">
                تتيح للإدارة حماية سرية حسابات المركز. بالوضع الافتراضي، يتم حجب إيرادات المركز وأسعار التكلفة للمواد والمعامل والمصروفات والأرباح العامة عن الطبيب، مع إتاحة مستحقاته الشخصية فقط.
              </p>
            </div>
          </div>

          {/* Policy Scope Selector Buttons */}
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => {
                setEditForm((c) => ({
                  ...c,
                  permissions: {
                    ...c.permissions,
                    financialScope: "own_commissions_only",
                    canViewClinicRevenue: false,
                    canViewClinicFinance: false,
                    canViewCostPrices: false,
                    canViewExpenses: false,
                    canViewClinicProfits: false,
                    canViewOtherDoctorsAccounts: false,
                    canViewOwnCommissions: true,
                  },
                }));
              }}
              className={`rounded-xl border p-3 text-right transition-all ${
                isHiddenFinanceActive
                  ? "border-amber-600 bg-white text-amber-950 shadow-sm ring-2 ring-amber-500/20"
                  : "border-amber-200 bg-amber-50/50 text-slate-600 hover:bg-white"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-amber-900">
                  🔒 وضع المالية المخفية (الافتراضي والآمن)
                </span>
                {isHiddenFinanceActive && (
                  <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                    ✓ نشط
                  </span>
                )}
              </div>
              <p className="mt-1 text-[10px] leading-normal text-slate-500">
                يرى الطبيب مستحقاته وعمولاته الشخصية فقط. أسعار التكلفة والمصروفات والأرباح وإيرادات المركز مخفية تماماً.
              </p>
            </button>

            <button
              type="button"
              onClick={() => {
                setEditForm((c) => ({
                  ...c,
                  permissions: {
                    ...c.permissions,
                    financialScope: "clinic_and_own",
                    canViewClinicRevenue: true,
                    canViewClinicFinance: true,
                    canViewCostPrices: true,
                    canViewExpenses: true,
                    canViewClinicProfits: true,
                  },
                }));
              }}
              className={`rounded-xl border p-3 text-right transition-all ${
                isClinicFinanceActive
                  ? "border-blue-600 bg-white text-blue-950 shadow-sm ring-2 ring-blue-500/20"
                  : "border-slate-200 bg-slate-50/50 text-slate-600 hover:bg-white"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-blue-900">
                  👁️ كشف إيرادات ومالية المركز بالكامل
                </span>
                {isClinicFinanceActive && (
                  <span className="rounded-md bg-blue-100 px-1.5 py-0.5 text-[10px] font-extrabold text-blue-800">
                    ✓ نشط
                  </span>
                )}
              </div>
              <p className="mt-1 text-[10px] leading-normal text-slate-500">
                كشف إيرادات المركز والتقارير التنفيذية (للأطباء الشركاء أو المشرفين الإداريين).
              </p>
            </button>
          </div>

          {/* Granular Privacy Toggles */}
          <div className="mt-3.5 space-y-2 rounded-xl border border-amber-200/80 bg-white p-3.5">
            <div className="mb-1 text-[11px] font-black text-slate-700">
              التحكم التفصيلي ببنود الخصوصية والتكاليف (مفاتيح تشغيل/إيقاف):
            </div>
            {FINANCE_PRIVACY_TOGGLES.map((cfg) => renderPermissionToggleRow(permissions, setEditForm, cfg))}
          </div>
        </div>

        {/* Section: AI Chatbot Permissions */}
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 shadow-xs">
          <h4 className="mb-3 flex items-center gap-2 text-xs font-black text-indigo-950">
            <span>🤖</span>
            <span>صلاحية المساعد الذكي (AI Staff Chatbot)</span>
          </h4>
          {renderPermissionToggleRow(permissions, setEditForm, AI_CHAT_TOGGLE)}
        </div>
      </div>
    </div>
  );
}
