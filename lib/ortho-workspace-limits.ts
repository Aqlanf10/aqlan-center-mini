// Doctor-only restrictions. Absence leaves Mini's existing clinical gates intact.
// Clearing a restriction can never supply a missing patient, image or plan grant.
export const workspaceLimitLabels = {
  blockOrthoWorkspaceRead: "حجب مساحة التقويم المتقدمة وأرشيف السيفالو وتقاريرهما",
  blockOrthoWorkspaceEdit: "منع حفظ تعديلات المساحة ومسوداتها واعتماداتها ودراسات السيفالو",
  blockOrthoMeasurements: "منع حفظ قياسات الصور والسيفالومتري وحجب قياسات الماسح",
  blockOrthoCaseMaintenance: "منع تغيير مرحلة الحالة أو تسجيل المثبّت أو إغلاقها من محرر الحالة",
  blockOrthoDailyAdjustment: "منع توثيق شدّة يومية جديدة من الاستديو أو ضمن توقيع الزيارة",
  blockOrthoCastDrafts: "منع حفظ مسودات قياسات القوالب",
  blockOrthoDiagnosisApproval: "منع اعتماد التشخيص",
  blockOrthoPlan: "منع حفظ خطة المساحة واعتمادها",
  blockOrthoPrint: "منع طباعة العرض من التقارير (PDF)",
  blockOrthoExport: "منع تصدير العرض (PPTX) وتنزيل ملف الحالة من التقارير",
} as const;
export type WorkspaceLimit = keyof typeof workspaceLimitLabels;
export type WorkspaceLimits = Partial<Record<WorkspaceLimit, boolean>>;
export const workspaceLimitKeys = Object.keys(workspaceLimitLabels) as WorkspaceLimit[];
export const isWorkspaceLimit = (key: string): key is WorkspaceLimit => Object.hasOwn(workspaceLimitLabels, key);
export const hasWorkspaceLimits = (value?: object | null) =>
  Boolean(value && Object.keys(value).some(isWorkspaceLimit));

export function isolatedWorkspaceLimits(value: object | undefined) {
  return Boolean(value && Object.keys(value).length &&
    Object.entries(value).every(([key, flag]) => isWorkspaceLimit(key) && typeof flag === "boolean"));
}
