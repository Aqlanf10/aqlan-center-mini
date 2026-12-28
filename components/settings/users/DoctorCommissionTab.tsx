import type { Dispatch, SetStateAction } from "react";
import type { CommissionCalculationMode } from "@/lib/doctor-permissions";
import { toInputAmount } from "@/lib/money";
import { CommissionCategoryEditor } from "@/components/settings/CommissionCategoryEditor";
import {
  SPECIAL_RATE_CATEGORY_OPTIONS,
  SPECIAL_RATE_QUICK_PRESETS,
  formatSpecialRateCategoryLabel,
} from "./helpers";
import type { ClinicServiceItem, EditUserFormState, SpecialRateDraft } from "./types";

export interface DoctorCommissionTabProps {
  editForm: EditUserFormState;
  setEditForm: Dispatch<SetStateAction<EditUserFormState>>;
  clinicServices: ClinicServiceItem[];
  newSpecialRate: SpecialRateDraft;
  setNewSpecialRate: Dispatch<SetStateAction<SpecialRateDraft>>;
  onAddSpecialRate: (override?: {
    name: string;
    percent: number;
    category?: string;
    serviceId?: number;
  }) => void;
  onRemoveSpecialRate: (rateId: string, serviceName: string, serviceId?: number) => void;
  onUpdateSpecialRatePercent: (rateId: string, newPercent: number) => void;
}

export function renderDoctorCommissionTab({
  editForm,
  setEditForm,
  clinicServices,
  newSpecialRate,
  setNewSpecialRate,
  onAddSpecialRate,
  onRemoveSpecialRate,
  onUpdateSpecialRatePercent,
}: DoctorCommissionTabProps) {
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
        هذه مسودة إعداد متقدم، وقد تختلف عن سياسة العمولة السارية حاليًا. فتح المسودة أو حفظ البيانات الأساسية لا يغيّر العمولة. يسري التعديل المالي الصريح عند حفظه من وقت الحفظ وفق أساس الاستحقاق.
      </p>
      {editForm.legacyServiceRatesReadOnly && (
        <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-950">
          توجد قواعد خدمات قديمة لا يمكن إعادة حفظها بأمان في هذا المحرر حاليًا. الإعدادات المالية للقراءة فقط؛ يمكنك تعديل البيانات الأساسية وحفظها دون تغيير العمولة.
        </p>
      )}
      <fieldset
        disabled={editForm.legacyServiceRatesReadOnly}
        aria-label="مسودة العمولة"
        className="min-w-0 space-y-4 disabled:opacity-70"
      >
        {/* Calculation Mode */}
        <div>
          <label className="mb-1.5 block font-black text-navy-900">
            طريقة احتساب المستحقات في المسودة
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {[
              { id: "percentage", label: "نسبة عامة موحدة (%)", hint: "نسبة ثابتة على كافة الخدمات والزيارات" },
              { id: "by_category", label: "نِسب متغيرة حسب التخصص والخدمة", hint: "نسبة مختلفة للتقويم والزراعة والعصب والحشوات..." },
              { id: "fixed", label: "مبلغ مقطوع ثابت", hint: "مبلغ محدد لكل إجراء أو جلسة علاج" },
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() =>
                  setEditForm((c) => ({
                    ...c,
                    commissionConfig: {
                      ...c.commissionConfig,
                      calculationMode: mode.id as CommissionCalculationMode,
                    },
                  }))
                }
                className={`rounded-xl border p-3 text-right transition-all ${
                  editForm.commissionConfig.calculationMode === mode.id
                    ? "border-emerald-500 bg-emerald-50/70 font-bold text-emerald-950 shadow-xs"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                }`}
              >
                <div className="text-xs font-extrabold">{mode.label}</div>
                <div className="mt-0.5 text-[10px] text-slate-500">{mode.hint}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Mode 1: Uniform Percentage */}
        {editForm.commissionConfig.calculationMode === "percentage" && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="mb-1 block font-bold text-slate-800">النسبة المئوية العامة في المسودة</label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                step="any"
                min={0}
                max={100}
                value={editForm.commissionConfig.defaultPercent}
                onInput={(event) => {
                  const defaultPercent = Math.max(0, Math.min(100, Number(event.currentTarget.value) || 0));
                  setEditForm((c) => ({
                    ...c,
                    commissionConfig: { ...c.commissionConfig, defaultPercent },
                  }));
                }}
                className="w-28 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-black text-navy-900"
              />
              <span className="text-xs text-slate-600">% من الإيراد الصافي</span>
            </div>
          </div>
        )}

        {/* Mode 2: By Service Category */}
        {editForm.commissionConfig.calculationMode === "by_category" && (
          <CommissionCategoryEditor
            config={editForm.commissionConfig}
            services={clinicServices}
            onCategoryChange={(key, percent) =>
              setEditForm((current) => ({
                ...current,
                commissionConfig: {
                  ...current.commissionConfig,
                  categoryRates: { ...current.commissionConfig.categoryRates, [key]: percent },
                },
              }))
            }
            onDefaultPercentChange={(percent) =>
              setEditForm((current) => ({
                ...current,
                commissionConfig: { ...current.commissionConfig, defaultPercent: percent },
              }))
            }
          />
        )}

        {/* Mode 3: Fixed Amount */}
        {editForm.commissionConfig.calculationMode === "fixed" && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="mb-1 block font-bold text-slate-800">
              المبلغ المقطوع لكل زيارة / إجراء (بالريال)
            </label>
            <div className="flex items-center gap-3">
              <input
                type="number"
                min={0}
                /* المبلغ يخزّن بوحدات الريال اليمني الصغرى — وهي وحدته
                   الكبرى نفسها؛ الضرب بمئة كان يخزّن مئة ضعف المكتوب. */
                value={toInputAmount(editForm.commissionConfig.fixedAmountPerVisitMinor || 0, "YER")}
                onChange={(e) =>
                  setEditForm((c) => ({
                    ...c,
                    commissionConfig: {
                      ...c.commissionConfig,
                      fixedAmountPerVisitMinor: Math.max(0, Number(e.target.value) || 0),
                    },
                  }))
                }
                className="w-36 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-black text-navy-900"
              />
              <span className="text-xs text-slate-600">ريال يمني</span>
            </div>
          </div>
        )}

        {/* Section: Custom Service Rates (النسب المخصصة لخدمات وإجراءات معينة كـ التقويم والزراعة) */}
        <div className="rounded-2xl border-2 border-emerald-500/20 bg-gradient-to-b from-emerald-50/40 via-white to-white p-4.5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-600 text-sm text-white shadow-xs">
                  🎯
                </span>
                <h4 className="text-sm font-black text-navy-900">
                  نسب خاصة في المسودة لخدمات وإجراءات معينة (مثل التقويم أو الزراعة)
                </h4>
              </div>
              <p className="mt-1 text-[11px] text-slate-600">
                تمنح هذه النسب استثناءً وأولوية قصوى على النسبة العامة عندما يؤدي الطبيب هذا الإجراء
                المحدد في الفاتورة.
              </p>
            </div>
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
              {editForm.legacyServiceRatesReadOnly
                ? "قواعد قديمة محفوظة"
                : `${editForm.commissionConfig.customServiceRates?.length || 0} نسب خاصة في المسودة`}
            </span>
          </div>

          {/* Quick Suggestions Chips */}
          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-extrabold text-slate-600">
                ⚡ إضافة سريعة لأشهر الإجراءات التخصصية بنقرة واحدة:
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {SPECIAL_RATE_QUICK_PRESETS.map((preset) => {
                const isAlreadyAdded = (editForm.commissionConfig.customServiceRates ?? []).some(
                  (r) => r.serviceName.trim().toLowerCase() === preset.name.toLowerCase(),
                );
                return (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => {
                      onAddSpecialRate({
                        name: preset.name,
                        percent: preset.percent,
                        category: preset.category,
                      });
                    }}
                    className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all ${
                      isAlreadyAdded
                        ? "border-emerald-300 bg-emerald-100 text-emerald-900 cursor-default opacity-80"
                        : "border-slate-200 bg-white text-slate-700 hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-950"
                    }`}
                  >
                    <span>{preset.icon}</span>
                    <span>{preset.name}</span>
                    <span className="rounded bg-slate-100 px-1 py-0.2 text-[10px] font-extrabold text-slate-700">
                      {preset.percent}%
                    </span>
                    {isAlreadyAdded ? (
                      <span className="text-[10px] text-emerald-700 font-extrabold">✓</span>
                    ) : (
                      <span className="text-slate-400">+</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* New Rate Form */}
          <div className="mt-4 rounded-xl border border-emerald-200/80 bg-emerald-50/30 p-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-black text-emerald-950">
                ➕ نموذج تخصيص نسبة لخدمة محددة
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setNewSpecialRate((c) => ({
                      ...c,
                      serviceMode: "from_list",
                      serviceId: null,
                      serviceName: "",
                    }))
                  }
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                    newSpecialRate.serviceMode === "from_list"
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  من قائمة المركز
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setNewSpecialRate((c) => ({
                      ...c,
                      serviceMode: "custom_text",
                      serviceId: null,
                      serviceName: "",
                    }))
                  }
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition-colors ${
                    newSpecialRate.serviceMode === "custom_text"
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  كتابة إجراء خاص
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              {/* Service Selection / Text Input */}
              <div className="sm:col-span-5">
                <label className="mb-1 block text-[11px] font-bold text-slate-700">
                  اسم الخدمة أو الإجراء
                </label>
                {newSpecialRate.serviceMode === "from_list" && clinicServices.length > 0 ? (
                  <select
                    value={newSpecialRate.serviceId ? String(newSpecialRate.serviceId) : ""}
                    onChange={(e) => {
                      const sId = Number(e.target.value);
                      const found = clinicServices.find((s) => s.id === sId);
                      if (found) {
                        setNewSpecialRate((c) => ({
                          ...c,
                          serviceId: found.id,
                          serviceName: found.name,
                          category: found.category || c.category,
                        }));
                      } else {
                        setNewSpecialRate((c) => ({
                          ...c,
                          serviceId: null,
                          serviceName: "",
                        }));
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900"
                  >
                    <option value="">-- اختر خدمة من المركز --</option>
                    {clinicServices.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} {s.category ? `(${s.category})` : ""}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={newSpecialRate.serviceName}
                    onChange={(e) =>
                      setNewSpecialRate((c) => ({ ...c, serviceName: e.target.value }))
                    }
                    placeholder="مثال: تقويم الأسنان، زراعة الغرسة السويسرية..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900 placeholder:text-slate-400"
                  />
                )}
              </div>

              {/* Special Percent Input */}
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-bold text-slate-700">
                  النسبة الخاصة (%)
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    step="any"
                    min={0}
                    max={100}
                    value={newSpecialRate.percent}
                    onChange={(e) =>
                      setNewSpecialRate((c) => ({
                        ...c,
                        percent: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                      }))
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-center text-xs font-black text-emerald-950"
                  />
                  <span className="text-xs font-bold text-slate-500">%</span>
                </div>
              </div>

              {/* Category Tag */}
              <div className="sm:col-span-3">
                <label className="mb-1 block text-[11px] font-bold text-slate-700">
                  التصنيف الطبي
                </label>
                <select
                  value={newSpecialRate.category}
                  onChange={(e) =>
                    setNewSpecialRate((c) => ({ ...c, category: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-800"
                >
                  {SPECIAL_RATE_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Submit Button */}
              <div className="flex items-end sm:col-span-2">
                <button
                  type="button"
                  onClick={() => onAddSpecialRate()}
                  disabled={!newSpecialRate.serviceName.trim()}
                  className="w-full rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-extrabold text-white shadow-xs transition-all hover:bg-emerald-700 disabled:opacity-40"
                >
                  + إضافة النسبة
                </button>
              </div>
            </div>

            {/* Optional Note */}
            <div className="mt-2">
              <input
                type="text"
                value={newSpecialRate.note}
                onChange={(e) =>
                  setNewSpecialRate((c) => ({ ...c, note: e.target.value }))
                }
                placeholder="ملاحظات اختيارية (مثال: تشمل جلسات الشد والمتابعة، أو بعد خصم الأدوات)"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-600 placeholder:text-slate-400"
              />
            </div>
          </div>

          {/* Active Custom Service Rates Table / List */}
          <div className="mt-4">
            <h5 className="mb-2 text-xs font-black text-navy-900">
              📋 جدول النسب الخاصة في المسودة:
            </h5>

            {(!editForm.commissionConfig.customServiceRates ||
              editForm.commissionConfig.customServiceRates.length === 0) ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-white p-5 text-center text-xs text-slate-500">
                <p className="font-bold text-slate-600">
                  {editForm.legacyServiceRatesReadOnly
                    ? "القواعد القديمة محفوظة، وتعديلها المالي غير متاح حاليًا."
                    : "لا توجد نسب خاصة مضافة في هذه المسودة."}
                </p>
                <p className="mt-1 text-[11px] text-slate-400">
                  عند حفظ تعديل مالي صريح، تستخدم المسودة النسبة العامة ({editForm.commissionConfig.defaultPercent}%)
                  أو الأقسام المحددة أعلاه. أضف نسبة خاصة للتقويم أو الزراعة لتطبيقها بدلاً من النسبة العامة.
                </p>
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
                <table className="w-full text-right text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-extrabold text-slate-700">
                    <tr>
                      <th className="p-2.5">الخدمة / الإجراء</th>
                      <th className="p-2.5">التصنيف</th>
                      <th className="p-2.5 text-center">النسبة المخصصة</th>
                      <th className="p-2.5">الفارق عن العامة</th>
                      <th className="p-2.5">ملاحظات</th>
                      <th className="p-2.5 text-center">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editForm.commissionConfig.customServiceRates.map((rate) => {
                      const diff = rate.percent - (editForm.commissionConfig.defaultPercent || 0);
                      return (
                        <tr key={rate.id} className="hover:bg-slate-50/80">
                          <td className="p-2.5 font-bold text-navy-900">
                            <div className="flex items-center gap-1.5">
                              <span className="text-emerald-700">🎯</span>
                              <span>{rate.serviceName}</span>
                            </div>
                          </td>
                          <td className="p-2.5">
                            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                              {formatSpecialRateCategoryLabel(rate.category)}
                            </span>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-1">
                              <input
                                type="number"
                                step="any"
                                min={0}
                                max={100}
                                value={rate.percent}
                                onInput={(event) =>
                                  onUpdateSpecialRatePercent(
                                    rate.id,
                                    Number(event.currentTarget.value) || 0,
                                  )
                                }
                                className="w-12 bg-transparent text-center font-black text-emerald-950 focus:outline-none"
                              />
                              <span className="text-[11px] font-extrabold text-emerald-800">%</span>
                            </div>
                          </td>
                          <td className="p-2.5">
                            {diff > 0 ? (
                              <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-extrabold text-emerald-900">
                                +{diff}% أزيد من العامة
                              </span>
                            ) : diff < 0 ? (
                              <span className="inline-flex items-center gap-0.5 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
                                {diff}% أقل من العامة
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-400">مماثلة للعامة</span>
                            )}
                          </td>
                          <td className="p-2.5 text-[11px] text-slate-500">
                            {rate.note || "—"}
                          </td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                onRemoveSpecialRate(
                                  rate.id,
                                  rate.serviceName,
                                  rate.serviceId,
                                )
                              }
                              title="حذف هذه النسبة الخاصة"
                              className="rounded-lg p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                            >
                              🗑️
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Deduction & Basis Options */}
        <div className="space-y-2 rounded-xl border border-slate-200 p-4">
          <h4 className="mb-2 font-black text-navy-900">خيارات الخصم وأساس الصرف</h4>

          <label className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
            <div>
              <div className="font-bold text-slate-800">
                خصم تكلفة المعمل أولاً قبل احتساب نسبة الطبيب
              </div>
              <div className="text-[10px] text-slate-400">
                (إجمالي الفاتورة - تكلفة المعمل) × نسبة الطبيب = الاستحقاق العادل
              </div>
            </div>
            <input
              type="checkbox"
              checked={editForm.commissionConfig.deductLabCost}
              onChange={(e) =>
                setEditForm((c) => ({
                  ...c,
                  commissionConfig: {
                    ...c.commissionConfig,
                    deductLabCost: e.target.checked,
                  },
                }))
              }
              className="h-4 w-4 rounded accent-brand-blue"
            />
          </label>

          <div className="pt-2">
            <label className="mb-1.5 block font-bold text-slate-800">أساس احتساب الصرف</label>
            <div className="flex flex-wrap gap-2">
              {[
                { id: "collected_cash", label: "على التحصيل الفعلي فقط (الافتراضي العادل)", hint: "لا عمولة على فاتورة لم تُحصّل" },
                { id: "invoiced", label: "على إجمالي الفواتير الصادرة", hint: "يُحسب الاستحقاق بمجرد إصدار الفاتورة" },
              ].map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() =>
                    setEditForm((c) => ({
                      ...c,
                      commissionConfig: {
                        ...c.commissionConfig,
                        basis: b.id as "collected_cash" | "invoiced",
                      },
                    }))
                  }
                  className={`flex-1 rounded-xl border p-2.5 text-right text-xs ${
                    editForm.commissionConfig.basis === b.id
                      ? "border-emerald-500 bg-emerald-50 font-bold text-emerald-950"
                      : "border-slate-200 bg-white text-slate-600"
                  }`}
                >
                  <div>{b.label}</div>
                  <div className="text-[10px] text-slate-400">{b.hint}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </fieldset>
    </div>
  );
}
