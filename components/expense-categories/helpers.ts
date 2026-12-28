import type { ExpenseCategoryDTO } from "@/lib/db";
import type { ExpenseCategoriesResponse } from "@/lib/expense-catalogue-visibility";
import type { SessionInfo } from "@/components/SessionProvider";
import type {
  BudgetFilter,
  EffectiveExpenseCategory,
  ExpenseCategoryDraftEdit,
  HeaderLink,
} from "./types";

export const EMPTY_CATEGORIES: ExpenseCategoryDTO[] = [];

export function getDefaultSelectedMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function buildSettingsHeaderLinks(
  canViewAdminSettings: boolean,
  isVerifiedOwner: boolean,
  session: SessionInfo | null,
): HeaderLink[] {
  if (!canViewAdminSettings) return [];
  const canManageLabDirectory =
    isVerifiedOwner || session?.effectivePermissions?.canManageLabDirectory !== false;
  const canManageLabServices =
    isVerifiedOwner || session?.effectivePermissions?.canManageLabServices !== false;
  const canManageLabPricing =
    isVerifiedOwner || session?.effectivePermissions?.canManageLabPricing !== false;
  const canManageUsers =
    isVerifiedOwner || session?.effectivePermissions?.canManageUsers !== false;
  const canViewAudit =
    isVerifiedOwner || session?.effectivePermissions?.canViewAudit !== false;
  const canExportData =
    isVerifiedOwner || session?.effectivePermissions?.canExportData !== false;
  const canEditOperational =
    isVerifiedOwner || session?.effectivePermissions?.canEditOperationalSettings !== false;
  return [
    { href: "/settings", label: "عام" },
    { href: "/settings/finance-expenses", label: "بنود المصروفات والميزانيات", current: true },
    ...(canManageLabDirectory ? [{ href: "/settings/laboratories", label: "المختبرات" }] : []),
    ...(canManageLabServices ? [{ href: "/settings/lab-services", label: "دليل الخدمات" }] : []),
    ...(canManageLabPricing ? [{ href: "/settings/lab-pricing", label: "جدول التسعير" }] : []),
    ...(canManageUsers ? [{ href: "/settings/users", label: "المستخدمون والصلاحيات" }] : []),
    ...(canViewAudit ? [{ href: "/settings/audit", label: "سجل التدقيق" }] : []),
    ...(canExportData ? [{ href: "/settings/export", label: "النسخ والتصدير" }] : []),
    ...(canEditOperational ? [{ href: "/settings/ai", label: "الذكاء الاصطناعي" }] : []),
  ];
}

export function buildExpenseCategoriesRequestKey(
  selectedMonth: string,
  includeInactive: boolean,
  session: SessionInfo | null,
): string {
  return JSON.stringify([
    selectedMonth,
    includeInactive,
    session?.username,
    session?.role,
    session?.permissions?.canViewExpenses,
    session?.permissions?.financeAccess?.viewReports,
    session?.effectivePermissions?.canViewExpenses,
    session?.effectivePermissions?.canEditFinanceSettings,
  ]);
}

export function isValidExpenseCategoriesResponse(
  data: unknown,
): data is ExpenseCategoriesResponse {
  if (!data || typeof data !== "object") return false;
  const candidate = data as Record<string, unknown>;
  if (!Array.isArray(candidate.categories)) return false;
  if (candidate.visibility !== "full" && candidate.visibility !== "catalogue") return false;
  if (
    candidate.visibility === "full" &&
    (!candidate.summary || !Array.isArray(candidate.standardExpenseAccounts))
  ) {
    return false;
  }
  return true;
}

export function extractUniqueGroups(categories: ExpenseCategoryDTO[]): string[] {
  const set = new Set<string>();
  categories.forEach((c) => {
    if (c.categoryGroup) set.add(c.categoryGroup);
  });
  return Array.from(set);
}

export function filterExpenseCategories(
  categories: ExpenseCategoryDTO[],
  searchQuery: string,
  selectedGroup: string,
  budgetFilter: BudgetFilter,
): ExpenseCategoryDTO[] {
  return categories.filter((cat) => {
    // Search
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const matchesName = cat.name.toLowerCase().includes(q);
      const matchesKey = cat.key.toLowerCase().includes(q);
      const matchesCode = cat.accountCode.toLowerCase().includes(q);
      const matchesAccount = cat.accountName.toLowerCase().includes(q);
      const matchesGroup = cat.categoryGroup.toLowerCase().includes(q);
      if (!matchesName && !matchesKey && !matchesCode && !matchesAccount && !matchesGroup) {
        return false;
      }
    }

    // Group filter
    if (selectedGroup !== "all" && cat.categoryGroup !== selectedGroup) {
      return false;
    }

    // Budget filter
    if (budgetFilter === "over" && !cat.isOverBudget) return false;
    if (budgetFilter === "within" && cat.isOverBudget) return false;

    return true;
  });
}

// Current effective values considering draft edits
export function getEffectiveCategory(
  cat: ExpenseCategoryDTO,
  draft?: ExpenseCategoryDraftEdit,
): EffectiveExpenseCategory {
  const monthlyBudgetMinor =
    draft?.monthlyBudgetMinor !== undefined ? draft.monthlyBudgetMinor : cat.monthlyBudgetMinor;
  const accountCode = draft?.accountCode !== undefined ? draft.accountCode : cat.accountCode;
  const isActive = draft?.isActive !== undefined ? draft.isActive : cat.isActive;
  const autoPostJournal =
    draft?.autoPostJournal !== undefined ? draft.autoPostJournal : cat.autoPostJournal !== false;
  const varianceMinor = monthlyBudgetMinor - cat.actualSpentMinor;
  const consumptionPercent =
    monthlyBudgetMinor > 0 ? Math.round((cat.actualSpentMinor / monthlyBudgetMinor) * 100) : 0;
  const isOverBudget = monthlyBudgetMinor > 0 && cat.actualSpentMinor > monthlyBudgetMinor;

  // نسبة الانحراف اللحظية: ((الفعلي - التقديري) ÷ التقديري) × 100
  let variancePercent = 0;
  if (monthlyBudgetMinor > 0) {
    variancePercent = Math.round(
      ((cat.actualSpentMinor - monthlyBudgetMinor) / monthlyBudgetMinor) * 100,
    );
  } else if (cat.actualSpentMinor > 0) {
    variancePercent = 100;
  } else {
    variancePercent = 0;
  }

  return {
    ...cat,
    monthlyBudgetMinor,
    accountCode,
    isActive,
    autoPostJournal,
    varianceMinor,
    consumptionPercent,
    variancePercent,
    isOverBudget,
  };
}
