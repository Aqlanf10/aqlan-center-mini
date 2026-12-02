/** Descriptive Mini inventory, not a permissions model. Never use these IDs to authorize or save. */
export const STAFF_ACTION_STATUS = {
  editable: "قابل للتخصيص",
  fixed: "قاعدة ثابتة",
  pending: "غير مربوط بمفتاح",
} as const;
export type StaffActionStatus = keyof typeof STAFF_ACTION_STATUS;

type StaffAction = Readonly<{
  label: string;
  status: StaffActionStatus;
  note: string;
  keywords?: string;
}>;
type Unit = Readonly<{ id: string; label: string; actions: readonly StaffAction[] }>;

export const STAFF_ACTION_UNITS: readonly Unit[] = [
  { id: "patients", label: "المرضى والملفات", actions: [
    { label: "تخصيص أرشفة أو دمج الملفات", status: "pending", note: "لا يوجد مفتاح مستقل في هذا المحرر لهذه الإجراءات. لا تغيّر هذه الصفحة الحماية الحالية للملفات.", keywords: "حذف المريض تكرار" },
  ] },
  { id: "appointments", label: "المواعيد", actions: [
    { label: "عرض جميع مواعيد المركز للطبيب", status: "editable", note: "من محرر المستخدمين للطبيب. عند الإيقاف يبقى العرض محدودًا بمواعيده، ومواعيد مرضاه المرتبطين به، والمواعيد غير المسندة. «عملي السريري» مستقل.", keywords: "جدول المواعيد الحجز عيادة" },
  ] },
  { id: "visits", label: "الزيارات والانتظار", actions: [
    { label: "تخصيص تصدير سجل الزيارات", status: "pending", note: "لا يوجد مفتاح فردي لهذا التصدير في لوحة صلاحيات الطاقم.", keywords: "طابور كشف الانتظار" },
  ] },
  { id: "clinical", label: "العيادة والتقويم والأشعة", actions: [
    { label: "تخصيص صلاحية مقارنة السيفالومتري", status: "pending", note: "لا يعرض هذا الفهرس مفتاحًا مستقلًا للمقارنة. لا يغيّر دخول مساحة التقويم.", keywords: "الأشعة الصور السيفالو" },
  ] },
  { id: "lab", label: "المختبر", actions: [
    { label: "طباعة إرسالية المختبر (A4)", status: "fixed", note: "للمدير والطبيب مع فحص نطاق المريض على الخادم؛ عرض طلب المختبر ليس إذن طباعة.", keywords: "المعمل طباعة" },
    { label: "عرض أسعار تكلفة المختبر للطبيب", status: "editable", note: "من إذن عرض أسعار التكلفة في محرر المستخدمين للطبيب. ليس إذن طباعة أو تعديل سعر.", keywords: "المعمل التكاليف" },
  ] },
  { id: "finance", label: "المالية والصندوق", actions: [
    { label: "تحصيل مدفوعات المرضى", status: "editable", note: "لكل موظف استقبال أو أمين صندوق ضمن محرر دوره الحالي. التحصيل ليس عرض إجماليات العيادة.", keywords: "الدفع القبض الكاشير" },
    { label: "طباعة سند القبض الذي أصدره الموظف", status: "editable", note: "إذن مستقل لموظف الاستقبال. لا يسمح بطباعة سندات زملائه.", keywords: "سندات الاستقبال قبض" },
    { label: "إلغاء فاتورة صادرة بالخطأ", status: "editable", note: "إذن مستقل يضبطه المالك الموثّق لحساب الاستقبال؛ لا يتجاوز ضوابط الفاتورة القائمة.", keywords: "الفواتير تصحيح الاستقبال" },
    { label: "تشغيل وردية الصندوق", status: "editable", note: "في محرر أمين الصندوق؛ لا يمنح تشغيل الوردية للمحاسب.", keywords: "فتح إغلاق الكاشير" },
    { label: "عرض كشف حساب المريض", status: "editable", note: "في محرري أمين الصندوق والمحاسب. الكشف الفردي منفصل عن تقارير دخل المركز.", keywords: "الرصيد المديونية" },
  ] },
  { id: "reports", label: "التقارير", actions: [
    { label: "عرض التقارير المالية المسموح بها للمحاسب", status: "editable", note: "من محرر المحاسب، للعرض فقط؛ لا يمنح كتابة أو تحصيلًا.", keywords: "الإيرادات الدخل" },
    { label: "تخصيص تصدير التقارير الشاملة", status: "pending", note: "لا يوجد مفتاح فردي لهذا التصدير في لوحة صلاحيات الطاقم.", keywords: "جداول CSV" },
  ] },
  { id: "inventory", label: "المخزون والمشتريات", actions: [
    { label: "عرض قيمة المخزون", status: "fixed", note: "تقرير التقييم للمدير فقط. لا يشمل هذا الوصف كشف تكلفة مواد مريض معيّن.", keywords: "جرد تقييم الأصناف" },
  ] },
  { id: "hr", label: "الموارد البشرية", actions: [
    { label: "تخصيص إدارة الحضور والإجازات", status: "pending", note: "هذه الأعمال لا تُضبط بمفتاح فردي في لوحة صلاحيات الطاقم.", keywords: "الدوام الطاقم" },
  ] },
  { id: "settings", label: "الإعدادات والطاقم والتدقيق", actions: [
    { label: "فتح لوحة صلاحيات الطاقم", status: "fixed", note: "وصول هذه اللوحة للمالك الموثّق؛ رابطها ليس إذنًا بالدخول.", keywords: "إدارة المستخدمين الحوكمة" },
    { label: "تفويض إدارة صلاحيات الطاقم", status: "pending", note: "لا يوجد مفتاح يفوّض إدارة هذه اللوحة من المحرر الحالي.", keywords: "منح سحب المالك" },
  ] },
];

function normalize(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").trim();
}

export function filterStaffActions(query: string, status: StaffActionStatus | "all", unitId: string): Unit[] {
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return STAFF_ACTION_UNITS.flatMap((unit) => {
    if (unitId !== "all" && unit.id !== unitId) return [];
    const actions = unit.actions.filter((action) => {
      if (status !== "all" && action.status !== status) return false;
      if (!terms.length) return true;
      const text = normalize(`${unit.label} ${action.label} ${action.keywords ?? ""}`);
      return terms.every((term) => text.includes(term));
    });
    return actions.length ? [{ ...unit, actions }] : [];
  });
}
