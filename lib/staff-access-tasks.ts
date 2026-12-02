import { canAssignTasks, canUseTasks } from "./hr-shared";
import type { StaffAccessAction, StaffAccessOverrides } from "./staff-access-types";

const base = { module: "المهام", page: "/hr/tasks", allowDelegation: false, legacy: canUseTasks } as const;
const withinTask = { ...base, dependencies: ["tasks.view"] } as const;
const clinic = { ...withinTask, eligibleRoles: ["admin", "doctor", "reception"] } as const;
export const taskStaffActions: readonly StaffAccessAction[] = [
  { ...base, key: "tasks.view", label: "عرض المهام", scope: "مهام الحساب والمهام المسندة لملفه الحالي؛ المهام المشتركة للفريق للمدير والاستقبال." },
  { ...clinic, key: "tasks.create", label: "إنشاء مهمة", scope: "مهمة خاصة للحساب أو مشتركة. يتطلب تعيين مسؤول صلاحية إسناد المهام." },
  { ...withinTask, key: "tasks.work", label: "تنفيذ المهمة", scope: "تحديث الحالة وإضافة تعليق والعمل في قائمة التحقق، ضمن المهام المسموح للحساب بتنفيذها." },
  { ...clinic, key: "tasks.manage", label: "تحرير بيانات المهمة", scope: "العنوان والوصف والأولوية والمواعيد ومشاركة المهمة الخاصة ضمن نطاق إدارتها." },
  { ...clinic, key: "tasks.assign", eligibleRoles: ["admin", "reception"], legacy: canAssignTasks,
    label: "إسناد مهمة لموظف", scope: "تعيين موظف للمهمة المشتركة أو إزالة الإسناد عند إنشائها أو تحريرها.",
    dependencies: ["tasks.view", "hr.directory.view"] },
  { ...clinic, key: "tasks.links.manage", label: "إدارة روابط المهمة", scope: "ربط سجل يستطيع الحساب قراءته بمهمة يديرها أو فك ارتباطه.",
    dependencies: ["tasks.manage"] },
  { ...clinic, key: "tasks.cancel", label: "إلغاء المهمة وإعادة فتحها", scope: "إلغاء مهمة ضمن نطاق عمل الموظف. تتطلب إعادة فتحها صلاحية تنفيذ المهمة أيضًا." },
  { ...clinic, key: "tasks.print", label: "طباعة كشف المهام", scope: "كشف مهام الحساب ومسؤولياته، أو كشف المهام المشتركة للمدير والاستقبال." },
];

export function taskAccess(session: { role: string; staffAccessOverrides?: StaffAccessOverrides } | null | undefined) {
  const role = session?.role;
  const decisions = session?.staffAccessOverrides;
  const legacy = canUseTasks(role);
  const view = !!session && (decisions?.["tasks.view"] ?? legacy);
  const clinicAllowed = (key: string) => view && legacy && decisions?.[key] !== false;
  const manage = clinicAllowed("tasks.manage");
  return {
    view, create: clinicAllowed("tasks.create"), work: view && (decisions?.["tasks.work"] ?? legacy),
    manage, assign: view && canAssignTasks(role) && decisions?.["hr.directory.view"] !== false && decisions?.["tasks.assign"] !== false,
    links: manage && decisions?.["tasks.links.manage"] !== false,
    cancel: clinicAllowed("tasks.cancel"), print: clinicAllowed("tasks.print"),
  };
}

export function taskRouteActions(path: string, method: string): readonly string[] {
  if ((method === "GET" || method === "HEAD") && ["/hr/tasks", "/api/tasks", "/api/tasks/[id]"].includes(path)) return ["tasks.view"];
  if (method === "PATCH" && path === "/api/tasks/[id]") return ["tasks.work"];
  if (method === "POST" && ["/api/tasks/[id]/comments", "/api/tasks/[id]/checklist"].includes(path)) return ["tasks.work"];
  return [];
}
