"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { PageHeader } from "@/components/PageHeader";
import { financeLinks } from "@/components/financeLinks";
import { useSetting } from "@/components/SettingsProvider";
import { useSession } from "@/components/SessionProvider";
import { exportExpenseBudgetToExcel } from "@/lib/expenseBudgetExport";
import { ExpenseBudgetReportModal } from "@/components/ExpenseBudgetReportModal";
import type { ExpenseCategoryDTO } from "@/lib/db";
import type { ExpenseCategoriesResponse } from "@/lib/expense-catalogue-visibility";
import {
  EMPTY_CATEGORIES,
  buildExpenseCategoriesRequestKey,
  buildSettingsHeaderLinks,
  extractUniqueGroups,
  filterExpenseCategories,
  getDefaultSelectedMonth,
  isValidExpenseCategoriesResponse,
} from "./expense-categories/helpers";
import type {
  BudgetFilter,
  ExpenseCategoryDraftEdit,
  ExpenseCategoryDraftField,
} from "./expense-categories/types";
import {
  renderAccountingBanner,
  renderActionToolbar,
  renderAlertMessages,
  renderBatchSaveBar,
  renderCatalogueOnlyView,
  renderFilterBar,
  renderKpiCards,
} from "./expense-categories/renderSections";
import { renderCategoriesTable } from "./expense-categories/renderCategoriesTable";
import { CreateCategoryModal } from "./expense-categories/CreateCategoryModal";
import { EditCategoryModal } from "./expense-categories/EditCategoryModal";

export function ExpenseCategoriesManager({
  headerMode = "finance",
}: {
  headerMode?: "finance" | "settings";
}) {
  const session = useSession();
  const isVerifiedOwner = session?.isOwner === true && session?.role === "admin";
  const isAdminUser = session?.role === "admin";
  const canEditFinanceSettings =
    isAdminUser &&
    (isVerifiedOwner || session?.effectivePermissions?.canEditFinanceSettings !== false);
  const canViewAdminSettings =
    isAdminUser &&
    (isVerifiedOwner || session?.effectivePermissions?.canViewSettings !== false);
  const readOnly = !canEditFinanceSettings;

  const settingsHeaderLinks = useMemo(
    () => buildSettingsHeaderLinks(canViewAdminSettings, isVerifiedOwner, session),
    [canViewAdminSettings, isVerifiedOwner, session],
  );

  const [loaded, setLoaded] = useState<{
    requestKey: string;
    data: ExpenseCategoriesResponse;
  } | null>(null);
  const loadController = useRef<AbortController | null>(null);
  const loadRevision = useRef(0);
  // اسم المركز للتقرير والتصدير من الإعدادات مباشرة: النسخة المكتوبة هنا
  // كانت تنشر اسمًا خاطئًا في كل تقرير يُطبع أو يُصدَّر من هذه الشاشة.
  const clinicName = useSetting("clinic.name");
  const clinicPhone = useSetting("clinic.phone");
  const clinicAddress = useSetting("clinic.address");

  // Filter & Search states
  const [selectedMonth, setSelectedMonth] = useState<string>(getDefaultSelectedMonth);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<string>("all");
  const [budgetFilter, setBudgetFilter] = useState<BudgetFilter>("all");

  // UI state
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);

  // Modals
  const [showReportModal, setShowReportModal] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingCategory, setEditingCategory] = useState<ExpenseCategoryDTO | null>(null);

  // Local modifications for inline editing
  const [draftEdits, setDraftEdits] = useState<Record<number, ExpenseCategoryDraftEdit>>({});

  const [syncingAccounting, setSyncingAccounting] = useState(false);

  const hasPendingChanges = Object.keys(draftEdits).length > 0;
  const requestKey = buildExpenseCategoriesRequestKey(selectedMonth, includeInactive, session);
  // A changed period or session must never render the previous financial payload,
  // even before the effect for its new request starts.
  const feed = loaded?.requestKey === requestKey ? loaded.data : null;
  const categories = feed?.visibility === "full" ? feed.categories : EMPTY_CATEGORIES;
  const summary = feed?.visibility === "full" ? feed.summary : null;
  const standardAccounts = feed?.visibility === "full" ? feed.standardExpenseAccounts : [];
  const baseCurrency = feed?.baseCurrency ?? "YER";

  // Reloads revoke the old report immediately; only the newest response may restore it.
  const loadData = useCallback(async () => {
    const revision = ++loadRevision.current;
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const current = () => revision === loadRevision.current && !controller.signal.aborted;
    setLoaded(null);
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    setShowReportModal(false);
    setShowCreateModal(false);
    setEditingCategory(null);
    setDraftEdits({});
    try {
      const query = new URLSearchParams();
      if (selectedMonth) query.set("month", selectedMonth);
      if (includeInactive) query.set("includeInactive", "true");

      const res = await fetch(`/api/finance/expense-categories?${query.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await res.json();
      if (!current()) return;
      if (!res.ok) throw new Error(data.message || "تعذّر تحميل البيانات.");
      if (!isValidExpenseCategoriesResponse(data)) {
        throw new Error("تعذّر التحقق من صلاحية عرض ميزانيات المصروفات.");
      }
      setLoaded({ requestKey, data });
    } catch (err: unknown) {
      if (current()) {
        setError(err instanceof Error ? err.message : "حدث خطأ أثناء تحميل بنود المصروفات.");
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [selectedMonth, includeInactive, requestKey]);

  useEffect(() => {
    void loadData();
    return () => {
      loadController.current?.abort();
    };
  }, [loadData]);

  // Handle inline modification
  const handleDraftChange = (
    id: number,
    field: ExpenseCategoryDraftField,
    value: string | number | boolean,
  ) => {
    setDraftEdits((prev) => {
      const current = prev[id] || {};
      return {
        ...prev,
        [id]: {
          ...current,
          [field]: value,
        },
      };
    });
  };

  // Sync and ensure auto-posting accounting linkage for all categories
  const handleSyncAccounting = async () => {
    setSyncingAccounting(true);
    setError(null);
    try {
      const res = await fetch("/api/finance/expense-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_accounting" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "تعذّر ضبط الربط المحاسبي.");

      setSuccessMsg(
        data.message || "تم ضبط وتأكيد الربط المحاسبي التلقائي لكافة البنود التشغيلية بنجاح.",
      );
      setTimeout(() => setSuccessMsg(null), 5000);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء ضبط الربط المحاسبي.");
    } finally {
      setSyncingAccounting(false);
    }
  };

  // Batch save pending changes
  const handleSaveBatch = async () => {
    if (!hasPendingChanges) return;
    setSavingBatch(true);
    setError(null);
    try {
      const updates = Object.entries(draftEdits).map(([idStr, changes]) => ({
        id: Number(idStr),
        ...changes,
      }));

      const res = await fetch("/api/finance/expense-categories", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "فشل حفظ التعديلات.");

      setSuccessMsg(`تم حفظ تعديلات ${data.updatedCount || updates.length} بنداً بنجاح.`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "تعذّر حفظ التغييرات.");
    } finally {
      setSavingBatch(false);
    }
  };

  // Discard draft edits
  const handleDiscardBatch = () => {
    setDraftEdits({});
  };

  // Delete / Deactivate category
  const handleDeleteCategory = async (cat: ExpenseCategoryDTO) => {
    const isPermanent = !cat.isSystem && cat.expensesCount === 0;
    const confirmMsg = isPermanent
      ? `هل أنت متأكد من حذف بند المصروف (${cat.name}) نهائياً؟`
      : `هل أنت متأكد من تعطيل بند المصروف (${cat.name})؟ لن يظهر في سندات الصرف الجديدة.`;

    if (!confirm(confirmMsg)) return;

    try {
      const res = await fetch(`/api/finance/expense-categories?id=${cat.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "تعذّر الحذف.");

      setSuccessMsg(
        data.deactivated
          ? `تم تعطيل بند المصروف (${cat.name}) بنجاح.`
          : `تم حذف بند المصروف (${cat.name}) نهائياً.`,
      );
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadData();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "حدث خطأ أثناء محاولة الحذف.");
    }
  };

  // Unique groups
  const groups = useMemo(() => extractUniqueGroups(categories), [categories]);

  // Filtered categories
  const filteredCategories = useMemo(
    () => filterExpenseCategories(categories, searchQuery, selectedGroup, budgetFilter),
    [categories, searchQuery, selectedGroup, budgetFilter],
  );

  const headerLinks =
    headerMode === "settings" ? settingsHeaderLinks : financeLinks("/finance/expense-categories");

  if (feed?.visibility !== "full") {
    return renderCatalogueOnlyView({
      links: headerLinks,
      loading,
      error,
      feed,
      onReload: () => void loadData(),
    });
  }

  return (
    <main
      data-testid="expense-budget-manager"
      className="mx-auto max-w-7xl p-4 sm:p-6 pb-28 text-slate-900"
      dir="rtl"
    >
      {/* Page Header */}
      <PageHeader
        title="إعدادات الربط المحاسبي لبنود المصروفات"
        subtitle="ربط كل بند من بنود المصروفات (كالكهرباء، الصيانة، الإيجار) بحسابه المقابل في دليل الحسابات لضمان الترحيل التلقائي للقيود المالية"
        links={headerLinks}
      />

      {/* Action Toolbar & Month Selector */}
      {renderActionToolbar({
        selectedMonth,
        onMonthChange: setSelectedMonth,
        includeInactive,
        onIncludeInactiveChange: setIncludeInactive,
        readOnly,
        syncingAccounting,
        onOpenCreate: () => setShowCreateModal(true),
        onSyncAccounting: handleSyncAccounting,
        onOpenReport: () => setShowReportModal(true),
        onExportExcel: () => {
          if (summary) {
            exportExpenseBudgetToExcel({
              clinicName,
              clinicPhone,
              clinicAddress,
              baseCurrency,
              categories: filteredCategories,
              month: selectedMonth,
            });
          }
        },
      })}

      {/* Accounting Linkage & Auto-Posting Confirmation Banner */}
      {renderAccountingBanner({
        readOnly,
        syncingAccounting,
        onSyncAccounting: handleSyncAccounting,
      })}

      {/* Success / Error Alerts */}
      {renderAlertMessages(successMsg, error)}

      {/* KPI Cards */}
      {summary &&
        renderKpiCards({
          summary,
          baseCurrency,
          budgetFilter,
          onToggleOverBudgetFilter: () =>
            setBudgetFilter(budgetFilter === "over" ? "all" : "over"),
        })}

      {/* Filter Tabs & Search Bar */}
      {renderFilterBar({
        searchQuery,
        onSearchQueryChange: setSearchQuery,
        selectedGroup,
        onSelectGroup: setSelectedGroup,
        groups,
        categories,
      })}

      {/* Floating Batch Save Bar */}
      {!readOnly &&
        hasPendingChanges &&
        renderBatchSaveBar({
          pendingCount: Object.keys(draftEdits).length,
          savingBatch,
          onSaveBatch: handleSaveBatch,
          onDiscardBatch: handleDiscardBatch,
        })}

      {/* Main Table */}
      {renderCategoriesTable({
        loading,
        filteredCategories,
        draftEdits,
        standardAccounts,
        baseCurrency,
        readOnly,
        onDraftChange: handleDraftChange,
        onEditCategory: setEditingCategory,
        onDeleteCategory: handleDeleteCategory,
      })}

      {/* CREATE CATEGORY MODAL */}
      {!readOnly && showCreateModal && (
        <CreateCategoryModal
          standardAccounts={standardAccounts}
          groups={groups}
          baseCurrency={baseCurrency}
          onClose={() => setShowCreateModal(false)}
          onCreated={() => {
            setShowCreateModal(false);
            setSuccessMsg("تمت إضافة بند المصروف بنجاح وربطه بالدليل المحاسبي.");
            setTimeout(() => setSuccessMsg(null), 3000);
            loadData();
          }}
        />
      )}

      {/* EDIT CATEGORY MODAL */}
      {!readOnly && editingCategory && (
        <EditCategoryModal
          category={editingCategory}
          standardAccounts={standardAccounts}
          groups={groups}
          baseCurrency={baseCurrency}
          onClose={() => setEditingCategory(null)}
          onUpdated={() => {
            setEditingCategory(null);
            setSuccessMsg("تم تحديث بيانات بند المصروف بنجاح.");
            setTimeout(() => setSuccessMsg(null), 3000);
            loadData();
          }}
        />
      )}

      {/* A4 REPORT & AUDIT MODAL */}
      {showReportModal && summary && (
        <ExpenseBudgetReportModal
          categories={filteredCategories}
          summary={summary}
          month={selectedMonth}
          clinicName={clinicName}
          baseCurrency={baseCurrency}
          onClose={() => setShowReportModal(false)}
        />
      )}
    </main>
  );
}
