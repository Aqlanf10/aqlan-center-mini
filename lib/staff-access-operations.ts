import { unifiedReportActions } from "./staff-unified-report-policy";
import type { StaffAccessAction, StaffAccessOverrides } from "./staff-access-types";

export const clinicMessageRole = (role: string) => ["admin", "reception", "doctor"].includes(role);
const frontDesk = (role: string) => role === "admin" || role === "reception";
const message = { module: "المراسلات", page: "/messages", allowDelegation: false, legacy: clinicMessageRole } as const;
const hr = { module: "الموارد البشرية", page: "/hr/reports", allowDelegation: false, legacy: (role: string) => role === "admin" } as const;
const direct = "communications.messages.view";
export const operationsStaffActions: readonly StaffAccessAction[] = [
  ...unifiedReportActions,
  { ...message, key: "settings.view", module: "الإعدادات", page: "/settings", label: "عرض إعدادات التشغيل", scope: "القيم التشغيلية الآمنة في إعدادات المركز، ومؤشرات إضافية ضمن نطاق الموظف الحالي." },
  { ...hr, key: "settings.operational.edit", module: "الإعدادات", page: "/settings", label: "تعديل إعدادات التشغيل", scope: "القيم التشغيلية المصنفة مع رقم نسختها وسبب التعديل حيث يلزم.", dependencies: ["settings.view"] },
  { ...hr, key: "settings.finance.edit", module: "الإعدادات", page: "/settings", label: "تعديل إعدادات المالية", scope: "القيم المالية المصنفة في إعدادات المركز دون إدارة إثبات الهوية أو بيانات التكامل.", dependencies: ["settings.view"] },
  { ...hr, key: "hr.reports.workforce", label: "عرض ملخص القوى العاملة", scope: "أعداد الموظفين حسب القسم وإحصاءات الحضور والإجازات من دون أسماء أو مبالغ." },
  { ...hr, key: "hr.reports.contracts", label: "عرض العقود القريبة من الانتهاء", scope: "العقود المنتهية قريبًا للموظف المرتبط بالحساب، أو عقود المركز في النطاق الإداري.", dependencies: ["hr.reports.workforce"] },
  { ...hr, key: "hr.reports.payroll", label: "عرض إجماليات الرواتب", scope: "إجمالي المستحق والمصروف والمتبقي في تقارير الموارد البشرية حسب العملة.", dependencies: ["hr.reports.workforce"] },
  { ...hr, key: "hr.contracts.print", page: "/hr/documents", label: "طباعة عقد موظف", scope: "العقد الخاص بالموظف المرتبط بالحساب بعد اعتماده، أو عقد المركز في النطاق الإداري." },
  { ...hr, key: "hr.payroll.print", page: "/hr/documents", label: "طباعة كشف المسير", scope: "بند راتب الموظف المرتبط بالحساب في المسير المعتمد، أو المسير الكامل في النطاق الإداري." },
  { ...hr, key: "hr.staff.print", page: "/hr/documents", label: "طباعة كشف الموظفين", scope: "شروط عمل الموظف المرتبط بالحساب وأجره، أو كشف الموظفين في النطاق الإداري." },
  { ...message, key: direct, label: "عرض محادثات الحساب", scope: "المحادثات الخاصة التي يكون الموظف طرفًا فيها. يبقى صندوق المرضى والبث ضمن نطاق الطاقم السريري والاستقبال." },
  { ...message, key: "communications.messages.send", label: "إرسال رسالة", scope: "إلى زميل نشط أو إلى محادثة يستطيع الموظف دخولها.", dependencies: [direct] },
  { ...message, key: "communications.messages.edit-own", label: "تعديل رسالة أرسلتها", scope: "نصوص الموظف غير المحذوفة داخل محادثاته.", dependencies: [direct] },
  { ...message, key: "communications.messages.delete-own", label: "حذف رسالة أرسلتها", scope: "حذف رسالة الموظف مع الاحتفاظ بموضعها في المحادثة.", dependencies: [direct] },
  { ...message, key: "communications.outbound.view", label: "عرض سجل الإرسال الخارجي", scope: "سجل الإرسال للمريض المحدد في نطاق الحساب. يرى المدير والاستقبال السجل العام.", legacy: frontDesk },
  { ...message, key: "communications.outbound.send", label: "إرسال رسالة عبر قناة خارجية", scope: "للمريض المحدد ضمن نطاق الحساب، إلى وسيلة الاتصال المسجلة وبعد التحقق من الموافقة. يحتفظ المدير والاستقبال بالإرسال المباشر القائم.", legacy: frontDesk,
    dependencies: ["communications.outbound.view"] },
];
type Subject = { role: string; staffAccessOverrides?: StaffAccessOverrides } | null | undefined;
export function hrReportRights(session: Subject) {
  const admin = session?.role === "admin";
  const grants = session?.staffAccessOverrides;
  const workforce = !!session && (grants?.["hr.reports.workforce"] ?? admin);
  return { workforce, contracts: workforce && (grants?.["hr.reports.contracts"] ?? admin),
    payroll: workforce && (grants?.["hr.reports.payroll"] ?? admin),
    printContracts: !!session && (grants?.["hr.contracts.print"] ?? admin),
    printPayroll: !!session && (grants?.["hr.payroll.print"] ?? admin), printStaff: !!session && (grants?.["hr.staff.print"] ?? admin) };
}

export function messageRights(session: Subject) {
  const legacy = !!session && clinicMessageRole(session.role);
  const decision = (key: string) => !!session && (session.staffAccessOverrides?.[key] ?? legacy);
  const view = decision(direct);
  const desk = !!session && frontDesk(session.role);
  const external = !!session && (session.staffAccessOverrides?.["communications.outbound.view"] ?? desk);
  return { view, clinical: view && legacy, send: view && decision("communications.messages.send"),
    edit: view && decision("communications.messages.edit-own"), remove: view && decision("communications.messages.delete-own"),
    external, externalSend: external && (session?.staffAccessOverrides?.["communications.outbound.send"] ?? desk) };
}

export function operationsRouteActions(path: string, method: string, query = new URLSearchParams()): readonly string[] {
  if (method === "GET" && (path === "/report" || path === "/api/report")) {
    const output = query.get("output");
    return [output === "share" ? "reports.day.share" : output === "print" ? "reports.day.print" : "reports.day.view"];
  }
  if (method === "GET" && query.get("report") === "chair-utilization") {
    if (path === "/print/report") return ["reports.unified.print"];
    if (path === "/api/reports") return [query.has("format") ? "reports.unified.export" : "reports.unified.view"];
  }
  if (method === "GET" && path === "/reports" && (!query.has("report") || query.get("report") === "chair-utilization")) return ["reports.unified.view"];
  if (method === "GET" && ["/reports/daily-clinic", "/api/reports/daily-clinic"].includes(path)) return ["reports.daily-clinic.view"];
  if (method === "GET" && ["/settings", "/api/settings"].includes(path)) return ["settings.view"];
  if (["POST","PATCH"].includes(method) && path === "/api/settings") return ["settings.operational.edit", "settings.finance.edit"];
  if (method === "GET" && ["/hr/reports", "/api/hr/reports"].includes(path)) return ["hr.reports.workforce"];
  if (method === "GET" && path === "/hr/documents") return ["hr.contracts.print","hr.payroll.print","hr.staff.print"];
  if (method === "GET" && path === "/print/hr/staff") return ["hr.staff.print"];
  if (method === "GET" && path === "/print/hr/contracts/[id]") return ["hr.contracts.print"];
  if (method === "GET" && path === "/print/hr/payroll/[id]") return ["hr.payroll.print"];
  if (path === "/api/messages/outbound") return method === "GET" ? ["communications.outbound.view"] : method === "POST" ? ["communications.outbound.send"] : [];
  if (path === "/messages" && method === "GET") return [direct, "communications.outbound.view"];
  if (path === "/api/messages") {
    const verbs: Record<string,string> = { GET: direct, POST: "communications.messages.send",
      PATCH: "communications.messages.edit-own", DELETE: "communications.messages.delete-own" };
    return verbs[method] ? [verbs[method]] : [];
  }
  return [];
}
