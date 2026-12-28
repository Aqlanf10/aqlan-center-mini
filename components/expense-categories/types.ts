import type { ExpenseCategoryDTO } from "@/lib/db";
import type { ExpenseCategoriesResponse } from "@/lib/expense-catalogue-visibility";

export interface StandardAccount {
  code: string;
  name: string;
}

export type ExpenseCategoryDraftField =
  | "accountCode"
  | "monthlyBudgetMinor"
  | "isActive"
  | "autoPostJournal";

export interface ExpenseCategoryDraftEdit {
  accountCode?: string;
  monthlyBudgetMinor?: number;
  isActive?: boolean;
  autoPostJournal?: boolean;
}

export type BudgetFilter = "all" | "over" | "within";

export type FullExpenseCategoriesResponse = Extract<
  ExpenseCategoriesResponse,
  { visibility: "full" }
>;

export type ExpenseCategoriesSummary = FullExpenseCategoriesResponse["summary"];

export interface HeaderLink {
  href: string;
  label: string;
  current?: boolean;
}

export interface EffectiveExpenseCategory extends ExpenseCategoryDTO {
  monthlyBudgetMinor: number;
  accountCode: string;
  isActive: boolean;
  autoPostJournal: boolean;
  varianceMinor: number;
  consumptionPercent: number;
  variancePercent: number;
  isOverBudget: boolean;
}
