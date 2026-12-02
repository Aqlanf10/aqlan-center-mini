import type { StaffAccessAction, StaffAccessOverrides } from "./staff-access-types";

export const clinicMessageRole = (role: string) => ["admin", "reception", "doctor"].includes(role);
const frontDesk = (role: string) => role === "admin" || role === "reception";
const message = { module: "المراسلات", page: "/messages", allowDelegation: false, legacy: clinicMessageRole } as const;
const hr = { module: "الموارد البشرية", page: "/hr/reports", allowDelegation: false, legacy: (role: string) => role === "admin" } as const;
const direct = "communications.messages.view";
export const operationsStaffActions: readonly StaffAccessAction[] = [
  { ...message, key: "settings.view", module: "الإعدادات", page: "/settings", label: "عرض إعدادات التشغيل", scope: "القيم التشغيلية الآمنة في إعدادات المركز، ومؤشرات إضافية ضمن نطاق الموظف الحالي." },
  { ...hr, key: "settings.operational.edit", module: "الإعدادات", page: "/settings", label: "تعديل إعدادات التشغيل", scope: "القيم التشغيلية المصنفة مع رقم نسختها وسبب التعديل حيث يلزم.", dependencies: ["settings.view"] },
  { ...hr, key: "settings.finance.edit", module: "الإعدادات", page: "/settings", label: "تعديل إعدادات المالية", scope: "القيم المالية المصنفة في إعدادات المركز دون إدارة إثبات الهوية أو بيانات التكامل.", dependencies: ["settings.view"] },
  { ...hr, key: "hr.reports.workforce", label: "عرض ملخص القوى العاملة", scope: "أعداد الموظفين حسب القسم وإحصاءات الحضور والإجازات من دون أسماء أو مبالغ." },
  { ...hr, key: "hr.reports.contracts", eligibleRoles: ["admin"], label: "عرض العقود القريبة من الانتهاء", scope: "الهوية الوظيفية ورقم العقد وأجل انتهائه في تقرير الموارد البشرية.", dependencies: ["hr.reports.workforce"] },
  { ...hr, key: "hr.reports.payroll", eligibleRoles: ["admin"], label: "عرض إجماليات الرواتب", scope: "إجمالي المستحق والمصروف والمتبقي في تقارير الموارد البشرية حسب العملة.", dependencies: ["hr.reports.workforce"] },
  { ...hr, key: "hr.contracts.print", eligibleRoles: ["admin"], label: "طباعة عقد موظف", scope: "نسخة العقد المحفوظ وشروط الأجر والملحقات للمخول بإدارة عقود الموظفين." },
  { ...hr, key: "hr.payroll.print", eligibleRoles: ["admin"], label: "طباعة كشف المسير", scope: "كشف المسير الفعلي وبنوده المالية للمخول بإدارة الرواتب." },
  { ...hr, key: "hr.staff.print", eligibleRoles: ["admin"], label: "طباعة كشف الموظفين", scope: "كشف الموظفين والأجر الحالي للمدير، ضمن مرشحات القسم والحالة." },
  { ...message, key: direct, label: "عرض محادثات الحساب", scope: "المحادثات الخاصة التي يكون الموظف طرفًا فيها. يبقى صندوق المرضى والبث ضمن نطاق الطاقم السريري والاستقبال." },
  { ...message, key: "communications.messages.send", label: "إرسال رسالة", scope: "إلى زميل نشط أو إلى محادثة يستطيع الموظف دخولها.", dependencies: [direct] },
  { ...message, key: "communications.messages.edit-own", label: "تعديل رسالة أرسلتها", scope: "نصوص الموظف غير المحذوفة داخل محادثاته.", dependencies: [direct] },
  { ...message, key: "communications.messages.delete-own", label: "حذف رسالة أرسلتها", scope: "حذف رسالة الموظف مع الاحتفاظ بموضعها في المحادثة.", dependencies: [direct] },
  { ...message, key: "communications.outbound.view", label: "عرض سجل الإرسال الخارجي", scope: "سجل قنوات المركز للمدير والاستقبال.", eligibleRoles: ["admin","reception"], legacy: frontDesk },
  { ...message, key: "communications.outbound.send", label: "إرسال رسالة عبر قناة خارجية", scope: "إرسال من قنوات المركز ضمن شروط موافقة المريض وسجل الردود.", eligibleRoles: ["admin","reception"], legacy: frontDesk,
    dependencies: ["communications.outbound.view"] },
];
type Subject = { role: string; staffAccessOverrides?: StaffAccessOverrides } | null | undefined;
export function hrReportRights(session: Subject) {
  const admin = session?.role === "admin";
  const grants = session?.staffAccessOverrides;
  const workforce = !!session && (grants?.["hr.reports.workforce"] ?? admin);
  return { workforce, contracts: workforce && admin && grants?.["hr.reports.contracts"] !== false,
    payroll: workforce && admin && grants?.["hr.reports.payroll"] !== false,
    printContracts: admin && grants?.["hr.contracts.print"] !== false,
    printPayroll: admin && grants?.["hr.payroll.print"] !== false, printStaff: admin && grants?.["hr.staff.print"] !== false };
}

export function messageRights(session: Subject) {
  const legacy = !!session && clinicMessageRole(session.role);
  const decision = (key: string) => !!session && (session.staffAccessOverrides?.[key] ?? legacy);
  const view = decision(direct);
  const desk = !!session && frontDesk(session.role);
  const external = desk && session.staffAccessOverrides?.["communications.outbound.view"] !== false;
  return { view, clinical: view && legacy, send: view && decision("communications.messages.send"),
    edit: view && decision("communications.messages.edit-own"), remove: view && decision("communications.messages.delete-own"),
    external, externalSend: external && session?.staffAccessOverrides?.["communications.outbound.send"] !== false };
}

export function operationsRouteActions(path: string, method: string): readonly string[] {
  if (method === "GET" && ["/settings", "/api/settings"].includes(path)) return ["settings.view"];
  if (["POST","PATCH"].includes(method) && path === "/api/settings") return ["settings.operational.edit", "settings.finance.edit"];
  if (method === "GET" && ["/hr/reports", "/api/hr/reports"].includes(path)) return ["hr.reports.workforce"];
  if (path === "/messages" && method === "GET") return [direct];
  if (path === "/api/messages") {
    const verbs: Record<string,string> = { GET: direct, POST: "communications.messages.send",
      PATCH: "communications.messages.edit-own", DELETE: "communications.messages.delete-own" };
    return verbs[method] ? [verbs[method]] : [];
  }
  return [];
}
