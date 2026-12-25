// Presentation only. Permissions, defaults and prerequisites remain in the
// existing server-backed role catalogs.
export const CLASSIC_PERMISSION_SECTIONS = [
  ["patients", "المرضى والملفات"],
  ["appointments", "المواعيد"],
  ["visits", "الزيارات والانتظار"],
  ["clinical", "العيادة والتقويم والأشعة والوصفات"],
  ["lab", "المختبر"],
  ["finance", "المالية والفواتير"],
  ["reports", "التقارير"],
  ["inventory", "المخزون والمشتريات"],
  ["hr", "الموارد البشرية"],
  ["messages", "الرسائل"],
  ["settings", "الإعدادات والطاقم والتدقيق"],
] as const;

export type ClassicPermissionSectionId = typeof CLASSIC_PERMISSION_SECTIONS[number][0];

export function classicPermissionSections<T extends { moduleId: string }>(entries: readonly T[]) {
  const destination = (key: string) => key === "plans" ? "finance" : key === "audit" ? "settings" : key;
  return CLASSIC_PERMISSION_SECTIONS.map(([id, titleAr]) => ({
    id, titleAr, entries: entries.filter(entry => destination(entry.moduleId) === id),
  }));
}

export function canOpenStaffPermissionsWorkspace(
  viewerIsOwner: boolean,
  viewerUserId: number | null,
  target: { id: number; role: string; isActive: boolean; isBoundOwner?: boolean },
) {
  return viewerIsOwner && viewerUserId !== null && target.id !== viewerUserId && target.isActive &&
    !target.isBoundOwner && ["reception", "doctor", "assistant", "cashier", "accountant", "admin"].includes(target.role);
}
