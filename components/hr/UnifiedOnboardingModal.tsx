"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import {
  contractKindRequiresSalary,
  type HrOnboardingCatalogView,
  type HrOnboardingPlanPreview,
} from "@/lib/hr-onboarding-preview";
import {
  HR_CONTRACT_KIND_LABEL,
  HR_DEPARTMENT_LABEL,
  type HrContractKind,
  type HrDepartment,
} from "@/lib/hr-shared";

export function UnifiedOnboardingModal({
  onClose,
}: {
  onClose: () => void;
}) {
  const [catalog, setCatalog] = useState<HrOnboardingCatalogView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [personKind, setPersonKind] = useState<"doctor" | "staff">("doctor");
  const [fullName, setFullName] = useState("");
  const [department, setDepartment] = useState<HrDepartment>("doctors");
  const [contractKind, setContractKind] = useState<HrContractKind>("commission");
  const [salaryAmount, setSalaryAmount] = useState("");
  const [accountMode, setAccountMode] = useState<"none" | "link_existing" | "create_new">("none");
  const [partyMode, setPartyMode] = useState<"none" | "link_existing" | "create_new">("none");
  const [preview, setPreview] = useState<HrOnboardingPlanPreview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const res = await fetch("/api/hr/onboarding", { cache: "no-store", signal: abort.signal });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.message ?? "تعذّر تحميل دليل التوظيف.");
        if (!abort.signal.aborted) setCatalog(data as HrOnboardingCatalogView);
      } catch (err) {
        if (!abort.signal.aborted) {
          setError(err instanceof Error ? err.message : "تعذّر تحميل دليل التوظيف.");
        }
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    })();
    return () => abort.abort();
  }, []);

  const salaryRequired = contractKindRequiresSalary(contractKind);

  const runPreview = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const parsedSalary = salaryAmount.trim() ? Number(salaryAmount) : null;
      const res = await fetch("/api/hr/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "preview",
          personKind,
          fullName: fullName.trim(),
          department,
          contractKind,
          salaryAmountMinor: parsedSalary && Number.isFinite(parsedSalary) ? Math.round(parsedSalary * 100) : null,
          accountMode,
          partyMode,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message ?? "تعذّرت معاينة خطة التوظيف.");
      setPreview(data as HrOnboardingPlanPreview);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّرت معاينة خطة التوظيف.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="معاينة التوظيف والربط الموحّد" alignTop>
      <div
        data-testid="unified-onboarding-modal"
        className="mx-auto w-full max-w-2xl min-w-0 space-y-4 overflow-x-hidden rounded-2xl bg-white p-4 shadow-raised sm:p-5"
        dir="rtl"
      >
        <div className="space-y-1">
          <h2 className="text-base font-bold text-navy-900 [overflow-wrap:anywhere] sm:text-lg">
            معاينة التوظيف والربط الموحّد (قراءة فقط)
          </h2>
          <p className="text-xs leading-5 text-navy-600 [overflow-wrap:anywhere]">
            {catalog?.mutationBlockedReasonAr ??
              "هذه الشاشة تبني خطة معاينة فقط ولا تنشئ حسابات دخول ولا تغيّر أي صلاحيات حتى يُعتمد ترحيل الهوية 0107."}
          </p>
        </div>

        {loading ? (
          <p className="py-6 text-center text-sm text-navy-500">جارٍ تحميل دليل السجلات القائمة…</p>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 font-semibold text-amber-900 [overflow-wrap:anywhere]">
              وضع الأمان مفعّل: الموظفون المسجّلون ({catalog?.staff.length ?? 0}) · الحسابات ({catalog?.accounts.length ?? 0}) · الجهات ({catalog?.parties.length ?? 0}) — الحفظ الموحّد غير مفعّل.
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                النوع
                <select
                  value={personKind}
                  onChange={(e) => {
                    const next = e.target.value === "doctor" ? "doctor" : "staff";
                    setPersonKind(next);
                    setDepartment(next === "doctor" ? "doctors" : "other");
                    setPreview(null);
                  }}
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                >
                  <option value="doctor">طبيب</option>
                  <option value="staff">موظف / طاقم إداري</option>
                </select>
              </label>

              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                الاسم الكامل
                <input
                  value={fullName}
                  onChange={(e) => { setFullName(e.target.value); setPreview(null); }}
                  placeholder="الاسم الكامل للمعاينة..."
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                />
              </label>

              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                القسم
                <select
                  value={department}
                  onChange={(e) => { setDepartment(e.target.value as HrDepartment); setPreview(null); }}
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                >
                  {Object.entries(HR_DEPARTMENT_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>

              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                نوع التعاقد
                <select
                  value={contractKind}
                  onChange={(e) => { setContractKind(e.target.value as HrContractKind); setPreview(null); }}
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                >
                  {Object.entries(HR_CONTRACT_KIND_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>

              {salaryRequired && (
                <label className="grid min-w-0 gap-1 font-bold text-navy-800 sm:col-span-2">
                  الراتب الأساسي (إلزامي لنوع التعاقد المختار)
                  <input
                    type="number"
                    min={0}
                    value={salaryAmount}
                    onChange={(e) => { setSalaryAmount(e.target.value); setPreview(null); }}
                    className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                  />
                </label>
              )}

              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                حساب الدخول
                <select
                  value={accountMode}
                  onChange={(e) => { setAccountMode(e.target.value as "none" | "link_existing" | "create_new"); setPreview(null); }}
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                >
                  <option value="none">بدون حساب دخول</option>
                  <option value="link_existing">ربط بحساب قائم (معاينة)</option>
                  <option value="create_new">إنشاء حساب جديد (محجوز لمسار B2)</option>
                </select>
              </label>

              <label className="grid min-w-0 gap-1 font-bold text-navy-800">
                الجهة المالية (parties)
                <select
                  value={partyMode}
                  onChange={(e) => { setPartyMode(e.target.value as "none" | "link_existing" | "create_new"); setPreview(null); }}
                  className="min-w-0 w-full max-w-full rounded-lg border border-navy-200 px-2.5 py-2 font-normal"
                >
                  <option value="none">بدون ربط مالي</option>
                  <option value="link_existing">ربط بجهة قائمة (معاينة)</option>
                  <option value="create_new">إنشاء جهة جديدة (معاينة)</option>
                </select>
              </label>
            </div>

            {error && (
              <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 font-bold text-red-700 [overflow-wrap:anywhere]">
                {error}
              </p>
            )}

            {preview && (
              <div
                data-testid="onboarding-plan-preview"
                className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 [overflow-wrap:anywhere]"
              >
                <div className="font-bold text-navy-900">ملخص خطة التوظيف (معاينة غير ملزمة):</div>
                <ul className="space-y-1 text-slate-700">
                  {preview.stepsAr.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ul>
                {preview.blockers.length > 0 && (
                  <ul className="list-disc space-y-1 pr-5 font-bold text-red-700">
                    {preview.blockers.map((b) => (
                      <li key={b.code}>{b.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-navy-100 px-4 py-2 font-semibold text-navy-800"
              >
                إغلاق
              </button>
              <button
                type="button"
                data-testid="preview-onboarding-plan"
                disabled={busy}
                onClick={() => void runPreview()}
                className="rounded-xl bg-navy-900 px-4 py-2 font-bold text-white disabled:opacity-50"
              >
                {busy ? "جارٍ البناء…" : "معاينة خطة التوظيف"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
