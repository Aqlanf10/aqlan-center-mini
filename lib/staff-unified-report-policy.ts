import { canAccessUnifiedReport } from "./report-access";
import type { StaffAccessOverrides, StaffAccessAction } from "./staff-access-types";
import { expenseReportAllowed } from "./staff-expense-report-policy";
const roles = ["admin", "reception", "accountant"] as const;
const report = { module: "التقارير", page: "/reports", allowDelegation: false,
  legacy: (role: string) => roles.some(value => value === role) } as const;
const day = { ...report, page: "/reports/daily-clinic", legacy: (role: string) => role === "admin" } as const;
const recap = {...report,page:"/report",legacy:(role:string)=>["admin","reception","doctor"].includes(role)} as const;
export function recapRights(session: Subject) {
  const legacy = !!session && recap.legacy(session.role);
  const action = (key:string) => !!session && (session.staffAccessOverrides?.["reports.day."+key] ?? legacy);
  const view = action("view");
  return {view, print:view && action("print"), share:view && action("share"), planned:view && legacy};
}
export const unifiedReportActions: readonly StaffAccessAction[] = [
  {...recap,key:"reports.day.view",label:"عرض تقرير الأداء اليومي",scope:"إحصاءات الحضور والكراسي وحمل الغد والمختبر. يبقى جدول المرضى في نطاق الفريق المعالج والاستقبال."},
  {...recap,key:"reports.day.print",label:"طباعة تقرير الأداء اليومي",scope:"التقرير المحدد بيومه ونطاق الحساب.",dependencies:["reports.day.view"]},
  {...recap,key:"reports.day.share",label:"مشاركة ملخص الأداء اليومي",scope:"مؤشرات مجمعة فقط في رسالة واتساب يراجعها الموظف قبل إرسالها.",dependencies:["reports.day.view"]},
  { ...report, key: "reports.unified.view", label: "عرض مركز التقارير", scope: "التقارير والحقول المسموحة للحساب. للموظف المفوّض حديثًا تقرير مجمّع لإشغال الكراسي دون أسماء المراجعين أو المال." },
  { ...report, key: "reports.unified.print", label: "طباعة تقرير", scope: "طباعة تقرير يستطيع الموظف قراءته بالمرشحات والأعمدة المختارة.", dependencies: ["reports.unified.view"] },
  { ...report, key: "reports.unified.export", label: "تنزيل CSV أو Excel لتقرير", scope: "ملف التقرير المرشّح بصلاحيات الموظف وحدود الحقول نفسها.", dependencies: ["reports.unified.view"] },
  { ...day, key: "reports.daily-clinic.view", label: "عرض كشف إقفال اليوم", scope: "كشف المركز اليومي بتفاصيل المرضى والتحصيل والمصروفات." },
  { ...day, key: "reports.daily-clinic.print", label: "طباعة كشف إقفال اليوم", scope: "ملخص أو كشف كامل لتاريخ محدد.", dependencies: ["reports.daily-clinic.view"] },
];
type Subject = {role:string; staffAccessOverrides?:StaffAccessOverrides; financeAccess?:{viewReports?:boolean;viewCommissions?:boolean}|null; permissions?:{financeAccess?:{viewReports?:boolean;viewCommissions?:boolean}|null}|null} | null | undefined;
export function unifiedReportAllowed(session: Subject, id: string, operation: "view" | "print" | "export") {
  if (!session) return false;
  if (id === "expense-payees") return expenseReportAllowed(session, operation);
  const legacy = canAccessUnifiedReport(session.role, id, session.financeAccess ?? session.permissions?.financeAccess);
  const grantableAggregate = id === "chair-utilization";
  return (legacy || grantableAggregate) && (session.staffAccessOverrides?.["reports.unified.view"] ?? legacy)
    && (session.staffAccessOverrides?.["reports.unified."+operation] ?? legacy);
}
/** A newly delegated aggregate has no staff/patient filter or directory projection. */
export function scopeReportFilters(session: NonNullable<Subject>, reportId: string, params: URLSearchParams) {
  if (reportId !== "chair-utilization" || canAccessUnifiedReport(session.role,reportId,session.financeAccess ?? session.permissions?.financeAccess)) return params;
  const scoped = new URLSearchParams();
  for (const key of ["report","preset","from","to"]) {
    for (const value of params.getAll(key)) scoped.append(key,value);
  }
  return scoped;
}
export function dailyClinicAllowed(session: Subject, operation: "view" | "print") {
  const legacy = session?.role === "admin";
  return !!session && (session.staffAccessOverrides?.["reports.daily-clinic.view"] ?? legacy)
    && (session.staffAccessOverrides?.["reports.daily-clinic."+operation] ?? legacy);
}
