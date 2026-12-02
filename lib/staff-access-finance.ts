import { financeReportAccess } from "./finance-report-visibility";
import { financeAccessFor } from "./finance-permissions";
import type { StaffAccessAction } from "./staff-access-types";

const page = "/staff/finance";
const moduleName = "المالية والصندوق";
const expenseReport = { module: "التقارير المالية", page: "/reports?report=expense-payees",
  allowDelegation: false, legacy: (role: string) => role === "admin" };
export const financeStaffActions: readonly StaffAccessAction[] = [
  { key: "reports.financial.view", module: "الدفاتر المحاسبية", label: "عرض الدفاتر والقوائم المالية للمركز", page: "/finance/accounting", allowDelegation: false,
    scope: "كل القيود ومصادرها وأسماء أطرافها وميزان المراجعة حسب العملة", legacy: r => r === "admin" || r === "accountant" },
  { key: "finance.journal.post", module: "الدفاتر المحاسبية", label: "تسجيل قيد يدوي", page: "/finance/accounting", allowDelegation: false,
    scope: "قيد متوازن لكل عملة في فترة مفتوحة؛ تبقى حركة النقد مقيدة بالوردية", legacy: r => r === "admin" },
  { ...expenseReport, key: "finance.expense-payees.view", label: "عرض تقرير المصروفات حسب المستفيد والبند",
    scope: "مصروفات المركز للفترة والمستفيد والبند المحددين، بحد أقصى 731 يومًا" },
  { ...expenseReport, key: "finance.expense-payees.print", label: "طباعة تقرير المصروفات",
    scope: "عرض الطباعة للفترة والمرشحات المحددة", dependencies: ["finance.expense-payees.view"] },
  { ...expenseReport, key: "finance.expense-payees.export", label: "تصدير تقرير المصروفات",
    scope: "CSV أو Excel من أعمدة ونتائج التقرير المصرح بعرضه", dependencies: ["finance.expense-payees.view"] },
  { key: "finance.patient-ledger.view", module: moduleName, label: "عرض رصيد مريض", page, allowDelegation: false,
    scope: "الرصيد بعملة كل حساب، ضمن نطاق مرضى الموظف",
    legacy: (r, p) => r === "admin" || r === "reception" || (r === "doctor" && p.canViewPatientPayments)
      || (["cashier", "accountant"].includes(r) && financeAccessFor(r, p.financeAccess).viewPatientLedger) },
  { key: "finance.invoices.create", module: moduleName, label: "إصدار فاتورة لمريض", page, allowDelegation: false,
    scope: "فاتورة بسعر معتمد أو بند يدوي مسبب، ضمن نطاق المرضى؛ لا يمنح قبضًا أو إلغاءً",
    legacy: r => r === "admin" || r === "reception" },
  { key: "finance.discounts.apply", module: moduleName, label: "تطبيق خصم على سعر بند", page, allowDelegation: false,
    scope: "ضمن حد المركز عند تنفيذ تصحيح فاتورة أو تسجيل علاج تاريخي مصرح به", legacy: role => role === "admin" },
  { key: "finance.discounts.override", module: moduleName, label: "تجاوز حد الخصم على سعر بند", page, allowDelegation: false,
    scope: "سعر بند مصرح بتعديله وتطبيق خصم عليه، مع سبب موثق", dependencies: ["finance.discounts.apply"], legacy: role => role === "admin" },
  { key: "finance.price-increases.apply", module: moduleName, label: "رفع سعر بند", page, allowDelegation: false,
    scope: "بند فاتورة أو علاج تاريخي مصرح بتعديله، مع توثيق السبب", legacy: role => role === "admin" },
  { key: "finance.invoices.correct", module: moduleName, label: "تصحيح فاتورة وإصدار بديل", page, allowDelegation: false,
    scope: "بنود الفاتورة وتسوياتها وجدول سدادها ضمن نطاق المريض، مع حفظ الأصل وسنداته", legacy: r => r === "admin" },
  { key: "finance.invoices.mark-paid", module: moduleName, label: "وسم فاتورة مسددة يدويًا", page, allowDelegation: false,
    scope: "تغيير حالة فاتورة مفتوحة ضمن نطاق المريض دون إنشاء سند قبض أو حركة صندوق", legacy: r => r === "admin" },
  { key: "finance.payments.collect", module: moduleName, label: "تحصيل دفعة مريض", page, allowDelegation: false,
    scope: "سند قبض في وردية مفتوحة، دون استرداد أو تصحيح سندات",
    legacy: (r, p) => r === "admin" || (r === "reception" && p.canCollectPayments === true)
      || (r === "cashier" && financeAccessFor(r, p.financeAccess).collectPayments) },
  { key: "finance.receipts.print-own", module: moduleName, label: "طباعة سنداتي", page, allowDelegation: false,
    scope: "سند أصدره حساب الموظف نفسه",
    legacy: (r, p) => ["admin", "cashier", "accountant"].includes(r) || (r === "reception" && p.canPrintOwnReceipts === true) },
  { key: "finance.receipts.print-others", module: moduleName, label: "طباعة سندات موظفين آخرين", page, allowDelegation: false,
    scope: "سند قائم لمريض ضمن نطاق الموظف، دون كشف صندوق العيادة",
    legacy: r => ["admin", "cashier", "accountant"].includes(r) },
  { key: "finance.lab-price-list.view", module: "المختبر", label: "عرض قائمة أسعار تكلفة المختبر", page, allowDelegation: false,
    scope: "المختبر والخدمة والتكلفة والعملة وتاريخ السريان؛ لا تعديل قواعد التسعير",
    legacy: (r, p) => r === "admin" || (r === "doctor" && p.canViewCostPrices === true) },
  { key: "finance.clinic-revenue-summary.view", module: "التقارير المالية", label: "عرض ملخص إيرادات العيادة", page: "/finance/reports",
    scope: "إيراد العيادة للفترة؛ تبقى أقسام المصروفات والأرباح تحت صلاحياتها",
    legacy: (r, p) => financeReportAccess(r, p, p.financeAccess).revenue },
  { key: "finance.clinic-revenue-summary.export", module: "الطباعة والتصدير", label: "تصدير ملخص الإيراد حسب العملة", page: "/finance/reports",
    scope: "ملف CSV للمقبوض والفوترة حسب العملة للفترة المعروضة", dependencies: ["finance.clinic-revenue-summary.view"],
    legacy: () => false },
];
