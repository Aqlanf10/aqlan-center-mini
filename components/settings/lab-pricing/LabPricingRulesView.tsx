"use client";

import { CURRENCY_LABEL, CURRENCY_SHORT, formatAmount } from "@/lib/money";
import {
  type LabPricingRule,
  type LabService,
  LAB_SERVICE_CATEGORY_META,
  LAB_TOOTH_SCOPE_META,
} from "@/lib/lab";
import type { HistoryServiceLab, LabRuleGroup, RuleStatus } from "./types";

export function LabPricingLoadingState() {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-slate-400">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-brand-blue border-t-transparent mb-3" />
      <p className="text-xs font-bold">جاري تحميل جدول التسعير وقواعد المعامل...</p>
    </div>
  );
}

export function LabPricingEmptyState({
  hasAnyRules,
  onOpenCreateModal,
}: {
  hasAnyRules: boolean;
  onOpenCreateModal: () => void;
}) {
  return (
    <div className="rounded-2xl border-2 border-dashed border-slate-200 bg-white p-12 text-center">
      <span className="text-4xl">🏷️</span>
      <h3 className="mt-3 text-sm font-black text-navy-950">لا توجد قواعد تسعير مطابقة للفلاتر</h3>
      <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
        {!hasAnyRules
          ? "لم يتم تسجيل أي أسعار لخدمات المختبرات بعد. يمكنك البدء بإضافة الأسعار المعتمدة لكل مختبر."
          : "جرب تغيير خيارات التصفية أو مسح عبارة البحث للعثور على الأسعار المطلوبة."}
      </p>
      <div className="mt-4 flex justify-center gap-3">
        <button
          onClick={onOpenCreateModal}
          className="rounded-xl bg-brand-blue px-4 py-2 text-xs font-black text-white shadow-xs hover:bg-brand-blue/90"
        >
          + إضافة أول قاعدة تسعير
        </button>
      </div>
    </div>
  );
}

export function LabPricingGroupedByLabView({
  groupedByLab,
  services,
  getRuleStatus,
  onPrintLabReport,
  onOpenCreateForLab,
  onOpenNewRateVersion,
  onOpenHistory,
  onOpenEditModal,
  onRequestDelete,
}: {
  groupedByLab: LabRuleGroup[];
  services: LabService[];
  getRuleStatus: (rule: LabPricingRule) => RuleStatus;
  onPrintLabReport: (labId: number) => void;
  onOpenCreateForLab: (labId: number) => void;
  onOpenNewRateVersion: (rule: LabPricingRule) => void;
  onOpenHistory: (target: HistoryServiceLab) => void;
  onOpenEditModal: (rule: LabPricingRule) => void;
  onRequestDelete: (rule: LabPricingRule) => void;
}) {
  return (
    <div className="space-y-6">
      {groupedByLab.map(({ lab, rules: labRules }) => (
        <div
          key={lab.id}
          className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
        >
          {/* Lab Card Header */}
          <div className="flex flex-wrap items-center justify-between border-b border-slate-100 bg-slate-50/80 px-4 py-3.5">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-blue/10 text-brand-blue font-black text-sm">
                🧪
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-black text-navy-950">{lab.name}</h3>
                  <span className="rounded-md bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                    {lab.currency}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  {labRules.filter((r) => getRuleStatus(r) === "active").length} سعر سارٍ ·{" "}
                  {labRules.length} قاعدة إجمالية
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={() => onPrintLabReport(lab.id)}
                className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50 hover:text-navy-950"
                title={`طباعة تقرير A4 بقائمة أسعار ${lab.name} السارية فقط بدون المنتهية`}
              >
                <span>🖨️</span>
                <span>طباعة الأسعار (A4)</span>
              </button>

              <button
                onClick={() => onOpenCreateForLab(lab.id)}
                className="flex items-center gap-1 rounded-lg border border-brand-blue/30 bg-white px-3 py-1.5 text-xs font-bold text-brand-blue shadow-2xs hover:bg-brand-blue/5"
              >
                <span>+</span>
                <span>إضافة سعر لهذا المعمل</span>
              </button>
            </div>
          </div>

          {/* Lab Rules Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/40 text-[11px] font-bold text-slate-500">
                  <th className="px-4 py-2.5">الخدمة السنية</th>
                  <th className="px-3 py-2.5">التصنيف والنطاق</th>
                  <th className="px-3 py-2.5 text-left">السعر / التكلفة</th>
                  <th className="px-3 py-2.5">تاريخ التفعيل (سارٍ من)</th>
                  <th className="px-3 py-2.5">تاريخ الانتهاء</th>
                  <th className="px-3 py-2.5 text-center">الحالة</th>
                  <th className="px-4 py-2.5 text-center">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {labRules.map((rule) => {
                  const svc = services.find((s) => s.id === rule.labServiceId);
                  const status = getRuleStatus(rule);
                  const catMeta = svc?.category ? LAB_SERVICE_CATEGORY_META[svc.category] : null;
                  const scopeMeta = svc?.toothScope ? LAB_TOOTH_SCOPE_META[svc.toothScope] : null;

                  return (
                    <tr
                      key={rule.id}
                      className={`transition hover:bg-slate-50/70 ${
                        status === "historical" ? "opacity-60 bg-slate-50/30" : ""
                      }`}
                    >
                      {/* Service Name & Code */}
                      <td className="px-4 py-3">
                        <div className="font-bold text-navy-950">
                          {svc?.name || rule.serviceName || `خدمة #${rule.labServiceId}`}
                        </div>
                        {svc?.code && (
                          <span className="font-mono text-[10px] text-slate-400">#{svc.code}</span>
                        )}
                        {rule.note && (
                          <div className="text-[10px] text-slate-500 mt-0.5">💬 {rule.note}</div>
                        )}
                      </td>

                      {/* Category & Scope */}
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1">
                          {catMeta && (
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${catMeta.bg} ${catMeta.text}`}
                            >
                              {catMeta.shortLabel}
                            </span>
                          )}
                          {scopeMeta && (
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${scopeMeta.badgeBg}`}
                            >
                              {scopeMeta.shortLabel}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Cost */}
                      <td className="px-3 py-3 text-left font-mono font-bold text-navy-950">
                        <span className="text-sm">
                          {formatAmount(rule.costMinor, rule.costCurrency)}
                        </span>{" "}
                        <span className="text-[10px] font-sans text-slate-500">
                          {CURRENCY_LABEL[rule.costCurrency]}
                        </span>
                      </td>

                      {/* Effective From */}
                      <td className="px-3 py-3 font-mono text-[11px] text-slate-700">
                        {rule.effectiveFrom}
                      </td>

                      {/* Effective To */}
                      <td className="px-3 py-3 font-mono text-[11px] text-slate-600">
                        {rule.effectiveTo ? (
                          rule.effectiveTo
                        ) : (
                          <span className="text-slate-400 font-sans text-[10px]">مستمر (حالي)</span>
                        )}
                      </td>

                      {/* Status Badge */}
                      <td className="px-3 py-3 text-center">
                        {status === "active" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            سارٍ حالياً
                          </span>
                        )}
                        {status === "historical" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                            منتهي
                          </span>
                        )}
                        {status === "future" && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-black text-blue-800">
                            يبدأ مستقبلاً
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => onOpenNewRateVersion(rule)}
                            title="تحديث السعر وتسجيل تاريخ تفعيل جديد"
                            className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 transition"
                          >
                            ⚡ تحديث السعر
                          </button>

                          <button
                            onClick={() =>
                              onOpenHistory({
                                labId: rule.partyId,
                                serviceId: rule.labServiceId,
                                labName: lab.name,
                                serviceName: svc?.name || rule.serviceName || "",
                              })
                            }
                            title="عرض السجل التاريخي لتغيرات السعر"
                            className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-200 transition"
                          >
                            📜 السجل
                          </button>

                          <button
                            onClick={() => onOpenEditModal(rule)}
                            title="تعديل بيانات السعر"
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-navy-900 transition"
                          >
                            ✏️
                          </button>

                          <button
                            onClick={() => onRequestDelete(rule)}
                            title="حذف قاعدة التسعير"
                            className="rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-700 transition"
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}

export function LabPricingFlatTableView({
  filteredRules,
  services,
  getRuleStatus,
  onOpenNewRateVersion,
  onOpenEditModal,
}: {
  filteredRules: LabPricingRule[];
  services: LabService[];
  getRuleStatus: (rule: LabPricingRule) => RuleStatus;
  onOpenNewRateVersion: (rule: LabPricingRule) => void;
  onOpenEditModal: (rule: LabPricingRule) => void;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-bold text-slate-500">
              <th className="px-4 py-3">المختبر</th>
              <th className="px-4 py-3">الخدمة السنية</th>
              <th className="px-3 py-3">التصنيف</th>
              <th className="px-3 py-3 text-left">التكلفة / السعر</th>
              <th className="px-3 py-3">تاريخ التفعيل</th>
              <th className="px-3 py-3">تاريخ الانتهاء</th>
              <th className="px-3 py-3 text-center">الحالة</th>
              <th className="px-4 py-3 text-center">الإجراءات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRules.map((rule) => {
              const svc = services.find((s) => s.id === rule.labServiceId);
              const status = getRuleStatus(rule);
              const catMeta = svc?.category ? LAB_SERVICE_CATEGORY_META[svc.category] : null;

              return (
                <tr
                  key={rule.id}
                  className={`transition hover:bg-slate-50/70 ${
                    status === "historical" ? "opacity-60 bg-slate-50/30" : ""
                  }`}
                >
                  <td className="px-4 py-3 font-bold text-navy-950">
                    {rule.partyName || `مختبر #${rule.partyId}`}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-bold text-navy-950">
                      {svc?.name || rule.serviceName || `خدمة #${rule.labServiceId}`}
                    </div>
                    {svc?.code && (
                      <span className="font-mono text-[10px] text-slate-400">#{svc.code}</span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    {catMeta && (
                      <span
                        className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${catMeta.bg} ${catMeta.text}`}
                      >
                        {catMeta.shortLabel}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-left font-mono font-bold text-navy-950">
                    {formatAmount(rule.costMinor, rule.costCurrency)}{" "}
                    {CURRENCY_SHORT[rule.costCurrency]}
                  </td>
                  <td className="px-3 py-3 font-mono text-[11px] text-slate-700">
                    {rule.effectiveFrom}
                  </td>
                  <td className="px-3 py-3 font-mono text-[11px] text-slate-600">
                    {rule.effectiveTo || "—"}
                  </td>
                  <td className="px-3 py-3 text-center">
                    {status === "active" && (
                      <span className="inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">
                        سارٍ حالياً
                      </span>
                    )}
                    {status === "historical" && (
                      <span className="inline-flex rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                        منتهي
                      </span>
                    )}
                    {status === "future" && (
                      <span className="inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-black text-blue-800">
                        مستقبلي
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      <button
                        onClick={() => onOpenNewRateVersion(rule)}
                        className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
                      >
                        تحديث السعر
                      </button>
                      <button
                        onClick={() => onOpenEditModal(rule)}
                        className="rounded p-1 text-slate-400 hover:text-navy-900"
                      >
                        ✏️
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
