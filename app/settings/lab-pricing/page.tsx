"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { LabPricingReportModal } from "@/components/LabPricingReportModal";
import { toInputAmount } from "@/lib/money";
import type { LabPricingRule, LabService } from "@/lib/lab";
import { clinicDateString } from "@/lib/schedule";
import { CLINIC_ZONE_FALLBACK } from "@/lib/clinicZone";
import type {
  HistoryServiceLab,
  Laboratory,
  PricingFormData,
  RuleStatus,
  StatusFilter,
  ViewGrouping,
} from "@/components/settings/lab-pricing/types";
import {
  LAB_PRICING_NAV_LINKS,
  buildCreateFormData,
  computePricingStats,
  filterPricingRules,
  getRuleStatus as resolveRuleStatus,
  groupRulesByLab,
  groupServicesByCategory,
} from "@/components/settings/lab-pricing/helpers";
import {
  LabPricingActionBanner,
  LabPricingFilterToolbar,
  LabPricingStatsCards,
} from "@/components/settings/lab-pricing/LabPricingHeaderSections";
import {
  LabPricingEmptyState,
  LabPricingFlatTableView,
  LabPricingGroupedByLabView,
  LabPricingLoadingState,
} from "@/components/settings/lab-pricing/LabPricingRulesView";
import { CreatePricingRuleModal } from "@/components/settings/lab-pricing/CreatePricingRuleModal";
import { NewRateVersionModal } from "@/components/settings/lab-pricing/NewRateVersionModal";
import { EditPricingRuleModal } from "@/components/settings/lab-pricing/EditPricingRuleModal";
import {
  DeletePricingRuleModal,
  ServiceHistoryModal,
} from "@/components/settings/lab-pricing/RuleHistoryAndDeleteModals";

export default function LabPricingPage() {
  const [rules, setRules] = useState<LabPricingRule[]>([]);
  const [services, setServices] = useState<LabService[]>([]);
  const [laboratories, setLaboratories] = useState<Laboratory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Filters & Views
  const [selectedLabId, setSelectedLabId] = useState<string>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [selectedStatus, setSelectedStatus] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewGrouping, setViewGrouping] = useState<ViewGrouping>("by_lab");

  // Modals
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isUpdateModalOpen, setIsUpdateModalOpen] = useState(false);
  const [isNewVersionModalOpen, setIsNewVersionModalOpen] = useState(false);
  const [isPrintReportOpen, setIsPrintReportOpen] = useState(false);
  const [printReportLabId, setPrintReportLabId] = useState<number | "all">("all");
  const [editingRule, setEditingRule] = useState<LabPricingRule | null>(null);
  const [historyServiceLab, setHistoryServiceLab] = useState<HistoryServiceLab | null>(null);
  const [deleteConfirmRule, setDeleteConfirmRule] = useState<LabPricingRule | null>(null);

  const today = useMemo(() => clinicDateString(new Date(), CLINIC_ZONE_FALLBACK), []);

  // Services grouped by category for dropdowns
  const groupedServicesByCategory = useMemo(() => groupServicesByCategory(services), [services]);

  // Form State
  const [formData, setFormData] = useState<PricingFormData>({
    partyId: "",
    labServiceId: "",
    cost: "",
    costCurrency: "YER",
    effectiveFrom: today,
    effectiveTo: "",
    note: "",
    closePreviousRule: true,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pricingRes, servicesRes, labsRes] = await Promise.all([
        fetch("/api/lab/pricing", { cache: "no-store" }),
        fetch("/api/lab/services?all=1", { cache: "no-store" }),
        fetch("/api/laboratories", { cache: "no-store" }),
      ]);

      if (!pricingRes.ok || !servicesRes.ok || !labsRes.ok) {
        if (pricingRes.status === 401 || servicesRes.status === 401 || labsRes.status === 401) {
          window.location.assign("/login");
          return;
        }
        throw new Error("تعذّر تحميل بيانات التسعير والخدمات.");
      }

      const [pricingData, servicesData, labsData] = await Promise.all([
        pricingRes.json(),
        servicesRes.json(),
        labsRes.json(),
      ]);

      const fetchedRules: LabPricingRule[] = pricingData.rules || [];
      const fetchedServices: LabService[] = servicesData.services || [];
      const fetchedLabs: Laboratory[] = labsData.laboratories || [];

      setRules(fetchedRules);
      setServices(fetchedServices);
      setLaboratories(fetchedLabs);

      // Check if URL has ?new=1 or ?create=1 to automatically open modal
      if (typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        if (
          params.get("new") === "1" ||
          params.get("create") === "1" ||
          params.get("action") === "new"
        ) {
          const defaultLabId = params.get("labId") ? Number(params.get("labId")) : undefined;
          const defaultServiceId = params.get("serviceId")
            ? Number(params.get("serviceId"))
            : undefined;
          setFormData(
            buildCreateFormData(
              fetchedLabs,
              fetchedServices,
              clinicDateString(new Date(), CLINIC_ZONE_FALLBACK),
              defaultLabId,
              defaultServiceId,
            ),
          );
          setIsCreateModalOpen(true);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "حدث خطأ غير متوقع.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Helpers to classify rule status
  const getRuleStatus = useCallback(
    (rule: LabPricingRule): RuleStatus => resolveRuleStatus(rule, today),
    [today],
  );

  // Filtered Rules
  const filteredRules = useMemo(
    () =>
      filterPricingRules(
        rules,
        services,
        { selectedLabId, selectedStatus, selectedCategory, searchQuery },
        today,
      ),
    [rules, selectedLabId, selectedStatus, selectedCategory, searchQuery, services, today],
  );

  // Statistics
  const stats = useMemo(() => computePricingStats(rules, today), [rules, today]);

  // Grouped by Lab
  const groupedByLab = useMemo(
    () => groupRulesByLab(filteredRules, laboratories),
    [filteredRules, laboratories],
  );

  // Handle open create modal
  const openCreateModal = (defaultLabId?: number, defaultServiceId?: number) => {
    setFormData(
      buildCreateFormData(laboratories, services, today, defaultLabId, defaultServiceId),
    );
    setIsCreateModalOpen(true);
  };

  // Handle open new rate version (updating price starting from a date)
  const openNewRateVersion = (rule: LabPricingRule) => {
    const svc = services.find((s) => s.id === rule.labServiceId);
    setFormData({
      partyId: String(rule.partyId),
      labServiceId: String(rule.labServiceId),
      /* القاعدة مخزّنة بالوحدات الصغرى؛ الخانة تتوقع الكبرى — وإلا ضُرب
         السعر مئة ضعف عند كل تحديث للسعر. */
      cost: toInputAmount(rule.costMinor, rule.costCurrency),
      costCurrency: rule.costCurrency,
      effectiveFrom: today,
      effectiveTo: "",
      note: `تحديث سعر اعتباراً من ${today} (${svc?.name || ""})`,
      closePreviousRule: true,
    });
    setEditingRule(rule);
    setIsNewVersionModalOpen(true);
  };

  // Submit Create / New Version
  const handleSaveRule = async (isNewVersion = false) => {
    if (!formData.partyId || !formData.labServiceId) {
      setError("يرجى اختيار المختبر والخدمة.");
      return;
    }
    const costNum = Number(formData.cost);
    if (isNaN(costNum) || costNum < 0) {
      setError("يرجى إدخال مبلغ صحيح للتكلفة.");
      return;
    }
    if (!formData.effectiveFrom) {
      setError("يرجى تحديد تاريخ بدء السريان.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/lab/pricing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partyId: Number(formData.partyId),
          labServiceId: Number(formData.labServiceId),
          cost: costNum,
          costCurrency: formData.costCurrency,
          effectiveFrom: formData.effectiveFrom,
          effectiveTo: formData.effectiveTo ? formData.effectiveTo : null,
          note: formData.note.trim() || null,
          closePreviousRule: formData.closePreviousRule,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || "تعذّر حفظ قاعدة التسعير.");
      }

      setSuccess(
        isNewVersion
          ? "تم تحديث السعر وتسجيل السعر الجديد بنجاح مع حفظ تاريخ السعر القديم."
          : "تمت إضافة قاعدة التسعير بنجاح.",
      );
      setTimeout(() => setSuccess(null), 4000);
      setIsCreateModalOpen(false);
      setIsNewVersionModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء الحفظ.");
    } finally {
      setBusy(false);
    }
  };

  // Submit Edit Rule
  const handleEditRule = async () => {
    if (!editingRule) return;
    const costNum = Number(formData.cost);
    if (isNaN(costNum) || costNum < 0) {
      setError("يرجى إدخال مبلغ صحيح.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/lab/pricing/${editingRule.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cost: costNum,
          costCurrency: formData.costCurrency,
          effectiveFrom: formData.effectiveFrom,
          effectiveTo: formData.effectiveTo ? formData.effectiveTo : null,
          note: formData.note.trim() || null,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || "تعذّر تعديل قاعدة التسعير.");
      }

      setSuccess("تم تعديل قاعدة التسعير بنجاح.");
      setTimeout(() => setSuccess(null), 3500);
      setIsUpdateModalOpen(false);
      setEditingRule(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء التعديل.");
    } finally {
      setBusy(false);
    }
  };

  // Submit Delete Rule
  const handleDeleteRule = async () => {
    if (!deleteConfirmRule) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/lab/pricing/${deleteConfirmRule.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.message || "تعذّر حذف قاعدة التسعير.");
      }
      setSuccess("تم حذف قاعدة التسعير بنجاح.");
      setTimeout(() => setSuccess(null), 3500);
      setDeleteConfirmRule(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "حدث خطأ أثناء الحذف.");
    } finally {
      setBusy(false);
    }
  };

  // Open Edit Modal
  const openEditModal = (rule: LabPricingRule) => {
    setEditingRule(rule);
    setFormData({
      partyId: String(rule.partyId),
      labServiceId: String(rule.labServiceId),
      /* كذلك التعديل: تُملأ الخانة بالوحدات الكبرى ليُحفظ المبلغ كما هو. */
      cost: toInputAmount(rule.costMinor, rule.costCurrency),
      costCurrency: rule.costCurrency,
      effectiveFrom: rule.effectiveFrom,
      effectiveTo: rule.effectiveTo || "",
      note: rule.note || "",
      closePreviousRule: false,
    });
    setIsUpdateModalOpen(true);
  };

  // History timeline for a specific service & lab
  const serviceHistoryRules = useMemo(() => {
    if (!historyServiceLab) return [];
    return rules
      .filter(
        (r) =>
          r.partyId === historyServiceLab.labId &&
          r.labServiceId === historyServiceLab.serviceId,
      )
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  }, [rules, historyServiceLab]);

  return (
    <main className="mx-auto max-w-6xl p-4 pb-32">
      <PageHeader
        title="جدول تسعير خدمات المختبرات"
        subtitle="إدارة تسعير التركيبات والأجهزة السنية لكل مختبر مع تواريخ السريان وضمان سلامة وتاريخ الطلبات القديمة"
        links={LAB_PRICING_NAV_LINKS}
      />

      {/* Notifications */}
      {error && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-bold text-red-800">
          <div className="flex items-center gap-2">
            <span>⚠️</span>
            <span>{error}</span>
          </div>
          <button onClick={() => setError(null)} className="text-red-600 hover:text-red-900">
            ✕
          </button>
        </div>
      )}

      {success && (
        <div className="mb-4 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-xs font-bold text-emerald-800">
          <div className="flex items-center gap-2">
            <span>✓</span>
            <span>{success}</span>
          </div>
          <button onClick={() => setSuccess(null)} className="text-emerald-600 hover:text-emerald-900">
            ✕
          </button>
        </div>
      )}

      {/* Hero Stats */}
      <LabPricingStatsCards
        stats={stats}
        laboratoriesCount={laboratories.length}
        servicesCount={services.length}
      />

      {/* Action Banner & Historical Guarantee Notice */}
      <LabPricingActionBanner
        onOpenPrintReport={() => {
          setPrintReportLabId(selectedLabId === "all" ? "all" : Number(selectedLabId));
          setIsPrintReportOpen(true);
        }}
        onOpenCreateModal={() => openCreateModal()}
      />

      {/* Search & Filter Toolbar */}
      <LabPricingFilterToolbar
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        selectedLabId={selectedLabId}
        onSelectedLabIdChange={setSelectedLabId}
        selectedCategory={selectedCategory}
        onSelectedCategoryChange={setSelectedCategory}
        selectedStatus={selectedStatus}
        onSelectedStatusChange={setSelectedStatus}
        viewGrouping={viewGrouping}
        onViewGroupingChange={setViewGrouping}
        laboratories={laboratories}
        filteredCount={filteredRules.length}
        totalCount={rules.length}
      />

      {/* Main Content Area */}
      {loading ? (
        <LabPricingLoadingState />
      ) : filteredRules.length === 0 ? (
        <LabPricingEmptyState
          hasAnyRules={rules.length > 0}
          onOpenCreateModal={() => openCreateModal()}
        />
      ) : viewGrouping === "by_lab" ? (
        <LabPricingGroupedByLabView
          groupedByLab={groupedByLab}
          services={services}
          getRuleStatus={getRuleStatus}
          onPrintLabReport={(labId) => {
            setPrintReportLabId(labId);
            setIsPrintReportOpen(true);
          }}
          onOpenCreateForLab={(labId) => openCreateModal(labId)}
          onOpenNewRateVersion={openNewRateVersion}
          onOpenHistory={setHistoryServiceLab}
          onOpenEditModal={openEditModal}
          onRequestDelete={setDeleteConfirmRule}
        />
      ) : (
        <LabPricingFlatTableView
          filteredRules={filteredRules}
          services={services}
          getRuleStatus={getRuleStatus}
          onOpenNewRateVersion={openNewRateVersion}
          onOpenEditModal={openEditModal}
        />
      )}

      {/* Modal: Create Pricing Rule */}
      {isCreateModalOpen && (
        <CreatePricingRuleModal
          formData={formData}
          setFormData={setFormData}
          services={services}
          laboratories={laboratories}
          groupedServicesByCategory={groupedServicesByCategory}
          today={today}
          busy={busy}
          onClose={() => setIsCreateModalOpen(false)}
          onSave={() => void handleSaveRule(false)}
        />
      )}

      {/* Modal: New Price Rate Version (تحديث السعر مع تفعيل تاريخ جديد) */}
      {isNewVersionModalOpen && editingRule && (
        <NewRateVersionModal
          editingRule={editingRule}
          formData={formData}
          setFormData={setFormData}
          busy={busy}
          onClose={() => setIsNewVersionModalOpen(false)}
          onSave={() => void handleSaveRule(true)}
        />
      )}

      {/* Modal: Edit Existing Rule */}
      {isUpdateModalOpen && editingRule && (
        <EditPricingRuleModal
          editingRule={editingRule}
          formData={formData}
          setFormData={setFormData}
          busy={busy}
          onClose={() => setIsUpdateModalOpen(false)}
          onSave={() => void handleEditRule()}
        />
      )}

      {/* Modal: Service History Timeline */}
      {historyServiceLab && (
        <ServiceHistoryModal
          historyServiceLab={historyServiceLab}
          serviceHistoryRules={serviceHistoryRules}
          getRuleStatus={getRuleStatus}
          onClose={() => setHistoryServiceLab(null)}
        />
      )}

      {/* Modal: Delete Confirmation */}
      {deleteConfirmRule && (
        <DeletePricingRuleModal
          deleteConfirmRule={deleteConfirmRule}
          busy={busy}
          onClose={() => setDeleteConfirmRule(null)}
          onConfirm={() => void handleDeleteRule()}
        />
      )}

      {/* Modal: Lab Pricing Official Report (A4 Printable Reference) */}
      {isPrintReportOpen && (
        <LabPricingReportModal
          laboratories={laboratories}
          services={services}
          rules={rules}
          initialLabId={printReportLabId}
          onClose={() => setIsPrintReportOpen(false)}
        />
      )}
    </main>
  );
}
