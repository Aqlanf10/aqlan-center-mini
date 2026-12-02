import type { StaffAccessAction } from "./staff-access-types";

const caseReport = {
  module: "التقويم",
  page: "/ortho",
  scope: "التقرير الخاص بحالة تقويم ضمن ملفات الطبيب المصرّح بها أو ملفات الإدارة، بحسب صلاحيات الصور والسجل.",
  eligibleRoles: ["doctor", "admin"],
  allowDelegation: false,
  legacy: (role: string) => role === "doctor" || role === "admin",
} satisfies Partial<StaffAccessAction>;

// These are the operations served by Mini's existing case presentation endpoint.
export const orthoReportActions: readonly StaffAccessAction[] = [
  { ...caseReport, key: "ortho.presentation.create", label: "إعداد عرض حالة تقويم" },
  { ...caseReport, key: "ortho.report.print", label: "طباعة عرض حالة تقويم", dependencies: ["ortho.presentation.create"] },
  { ...caseReport, key: "ortho.report.export", label: "تصدير عرض حالة تقويم إلى PowerPoint", dependencies: ["ortho.presentation.create"] },
];
