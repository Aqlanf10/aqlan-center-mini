"use client";

import { CURRENCY_LABEL, formatAmount } from "@/lib/money";
import type { LabPricingRule } from "@/lib/lab";
import type { HistoryServiceLab, RuleStatus } from "./types";

export function ServiceHistoryModal({
  historyServiceLab,
  serviceHistoryRules,
  getRuleStatus,
  onClose,
}: {
  historyServiceLab: HistoryServiceLab;
  serviceHistoryRules: LabPricingRule[];
  getRuleStatus: (rule: LabPricingRule) => RuleStatus;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-black text-navy-950">السجل التاريخي لأسعار الخدمة</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {historyServiceLab.labName} — {historyServiceLab.serviceName}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-navy-900">
            ✕
          </button>
        </div>

        <div className="mt-4 max-h-[60vh] overflow-y-auto space-y-3">
          {serviceHistoryRules.map((hr) => {
            const status = getRuleStatus(hr);
            return (
              <div
                key={hr.id}
                className={`relative rounded-xl border p-3.5 transition ${
                  status === "active"
                    ? "border-emerald-200 bg-emerald-50/50"
                    : "border-slate-200 bg-white opacity-80"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-black text-navy-950">
                      {formatAmount(hr.costMinor, hr.costCurrency)}{" "}
                      {CURRENCY_LABEL[hr.costCurrency]}
                    </span>
                    {status === "active" ? (
                      <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">
                        السعر الساري حالياً
                      </span>
                    ) : (
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                        فترة سابقة
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-slate-400">بواسطة: {hr.createdBy}</span>
                </div>

                <div className="mt-2 flex items-center gap-3 text-[11px] text-slate-600">
                  <div>
                    <strong>تاريخ السريان:</strong> {hr.effectiveFrom}
                  </div>
                  <div>
                    <strong>تاريخ الانتهاء:</strong> {hr.effectiveTo || "مستمر"}
                  </div>
                </div>

                {hr.note && (
                  <div className="mt-2 text-[10px] text-slate-500 bg-white/70 rounded p-1.5 border border-slate-100">
                    {hr.note}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 flex justify-end border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-200"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}

export function DeletePricingRuleModal({
  deleteConfirmRule,
  busy,
  onClose,
  onConfirm,
}: {
  deleteConfirmRule: LabPricingRule;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
        <h3 className="text-sm font-black text-navy-950">تأكيد حذف قاعدة التسعير</h3>
        <p className="mt-2 text-xs text-slate-600">
          هل أنت متأكد من حذف قاعدة تسعير <strong>{deleteConfirmRule.serviceName}</strong> للمختبر{" "}
          <strong>{deleteConfirmRule.partyName}</strong>؟
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-3.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-50"
          >
            إلغاء
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="rounded-xl bg-red-600 px-4 py-1.5 text-xs font-black text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? "جاري الحذف..." : "تأكيد الحذف"}
          </button>
        </div>
      </div>
    </div>
  );
}
