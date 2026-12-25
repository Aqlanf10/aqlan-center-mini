"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeader } from "@/components/PageHeader";
import { CollectPaymentModal } from "@/components/CollectPaymentModal";
import { PatientLedger } from "@/components/PatientLedger";
import { useSession, type SessionInfo } from "@/components/SessionProvider";
import { notifyStaffAccessUpdated } from "@/lib/staff-access-sync";
import { CLINIC_BASE_CURRENCY, CURRENCIES, CURRENCY_LABEL, formatMoney } from "@/lib/money";
import type { readReceptionPatientAccount } from "@/lib/reception-patient-account";

type SearchPatient = {
  id: number;
  fullName: string;
  patientNumber: string;
  phone: string | null;
};

type ReceptionMoney = Awaited<ReturnType<typeof readReceptionPatientAccount>> & {
  openVisitId: number | null;
};

const CURRENCY_BADGE: Record<(typeof CURRENCIES)[number], string> = {
  YER: "ريال يمني (YER)",
  SAR: "ريال سعودي (SAR)",
  USD: "دولار أمريكي (USD)",
};

function readPerm(session: SessionInfo | null, key: string, fallback: boolean): boolean {
  if (session?.effectivePermissions && typeof session.effectivePermissions[key] === "boolean") {
    return session.effectivePermissions[key];
  }
  const legacy = session?.permissions as Record<string, unknown> | null | undefined;
  if (legacy && typeof legacy[key] === "boolean") return legacy[key] as boolean;
  return fallback;
}

export function ReceptionShift() {
  const session = useSession();
  const refreshSession = useCallback(() => {
    notifyStaffAccessUpdated();
  }, []);
  const [shift, setShift] = useState<number | null>();
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [needsDifferenceReason, setNeedsDifferenceReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);

  // شباك التحصيل المباشر من الصندوق (بيانات مريض واحد مصرّح به فقط — بلا إجماليات للمركز)
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchPatient[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [selectedPatient, setSelectedPatient] = useState<SearchPatient | null>(null);
  const [patientMoney, setPatientMoney] = useState<ReceptionMoney | null>(null);
  const [patientMoneyLoading, setPatientMoneyLoading] = useState(false);
  const [patientMoneyError, setPatientMoneyError] = useState("");
  const [patientMoneyVersion, setPatientMoneyVersion] = useState(0);
  const [choice, setChoice] = useState("");
  const [collectOpen, setCollectOpen] = useState(false);
  const [lastReceiptId, setLastReceiptId] = useState<number | null>(null);

  const hasLiveEffective = Boolean(session?.effectivePermissions);
  const canOperateShift = readPerm(session, "canOperateShift", true);
  const canViewPatients = readPerm(session, "canViewPatients", true);
  const canViewPatientPayments = readPerm(session, "canViewPatientPayments", true);
  const canViewInvoices = readPerm(session, "canViewInvoices", true);
  const canViewPlans = readPerm(session, "canViewPlans", true);
  const canCollectPayments = readPerm(session, "canCollectPayments", false);
  const canPrintOwnReceipts = readPerm(session, "canPrintOwnReceipts", false);
  const canViewOperationalReports = readPerm(session, "canViewOperationalReports", true);
  const canReadShiftState = canOperateShift || canCollectPayments;
  const canSearchCashdesk = canViewPatients && canViewPatientPayments;

  // قراءة حالة الوردية المفتوحة (مقيدة خادميًا بـ { open: { id } | null } فقط بلا إجماليات)
  useEffect(() => {
    if (!canReadShiftState) {
      setShift(null);
      return;
    }
    const controller = new AbortController();
    fetch("/api/shifts", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (response.status === 403) {
          void refreshSession();
          if (!controller.signal.aborted) {
            setShift(null);
          }
          return;
        }
        if (!response.ok) throw new Error();
        const state = await response.json();
        if (!controller.signal.aborted) {
          setShift(state.open?.id ?? null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setIsError(true);
          setMessage("تعذّر التحقق من حالة الوردية.");
        }
      });
    return () => controller.abort();
  }, [version, canReadShiftState, refreshSession]);

  // إذا سُحبت صلاحية المرضى أو حساب المريض في جلسة مفتوحة، يُفرّغ البحث والبطاقة فورًا
  useEffect(() => {
    if (!canSearchCashdesk) {
      setSearchResults([]);
      setSearchError("");
      setSelectedPatient(null);
      setPatientMoney(null);
      setPatientMoneyError("");
      setCollectOpen(false);
    }
  }, [canSearchCashdesk]);

  // البحث عن مريض للتحصيل المباشر عبر المسار المصرّح به (هوية فقط)
  const runSearch = useCallback(
    async (q: string) => {
      if (!canSearchCashdesk) {
        setSearchResults([]);
        setSearchError("");
        return;
      }
      const trimmed = q.trim();
      if (!trimmed) {
        setSearchResults([]);
        setSearchError("");
        return;
      }
      setSearching(true);
      setSearchError("");
      try {
        const res = await fetch(`/api/patients?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" });
        if (!res.ok) {
          if (res.status === 403) void refreshSession();
          const body = await res.json().catch(() => null);
          setSearchError(body?.message ?? "تعذّر البحث عن المريض.");
          setSearchResults([]);
          return;
        }
        const data = await res.json();
        setSearchResults(Array.isArray(data) ? data.slice(0, 12) : []);
      } catch {
        setSearchError("تعذّر الاتصال أثناء البحث عن المريض.");
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    },
    [canSearchCashdesk, refreshSession],
  );

  useEffect(() => {
    if (!canSearchCashdesk) return;
    const timer = setTimeout(() => {
      void runSearch(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, runSearch, canSearchCashdesk]);

  const financePermSignature = JSON.stringify([
    canViewPatientPayments,
    canViewInvoices,
    canCollectPayments,
    canPrintOwnReceipts,
  ]);

  // تحميل حساب المريض المحدد فقط عبر projection=reception-money المصرّح به
  useEffect(() => {
    if (!selectedPatient || !canSearchCashdesk) {
      setPatientMoney(null);
      setPatientMoneyError("");
      return;
    }
    const controller = new AbortController();
    setPatientMoneyLoading(true);
    setPatientMoneyError("");
    fetch(`/api/patients/${selectedPatient.id}?projection=reception-money`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 403) void refreshSession();
          const body = await res.json().catch(() => null);
          throw new Error(body?.message ?? "تعذّر تحميل حساب المريض.");
        }
        const data: ReceptionMoney = await res.json();
        if (!controller.signal.aborted) {
          setPatientMoney(data);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setPatientMoney(null);
          setPatientMoneyError(err instanceof Error ? err.message : "تعذّر تحميل حساب المريض.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setPatientMoneyLoading(false);
      });
    return () => controller.abort();
  }, [selectedPatient, patientMoneyVersion, canSearchCashdesk, financePermSignature, refreshSession]);

  async function submitShift(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canOperateShift || busy || shift === undefined) return;
    const values = new FormData(event.currentTarget);
    const amounts = Object.fromEntries(CURRENCIES.map((currency) => [currency, values.get(currency)]));
    setBusy(true);
    setMessage("");
    setIsError(false);
    try {
      const response = await fetch("/api/shifts", {
        method: shift ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          shift
            ? { id: shift, counted: amounts, differenceReason: values.get("reason") }
            : { opening: amounts },
        ),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 403) void refreshSession();
        setIsError(true);
        setNeedsDifferenceReason(response.status === 409 && data?.code === "difference_reason_required");
        setMessage(data.message ?? "تعذّر تنفيذ العملية.");
        return;
      }
      setNeedsDifferenceReason(false);
      setShift(shift ? null : data.id);
      setIsError(false);
      setMessage(shift ? "أُغلقت الوردية بنجاح." : "فُتحت الوردية بنجاح.");
    } catch {
      setShift(undefined);
      setIsError(true);
      setMessage("تعذّر تأكيد النتيجة. تحقّق من حالة الوردية.");
    } finally {
      setBusy(false);
    }
  }

  const refreshSelectedPatient = () => {
    setCollectOpen(false);
    setChoice("");
    setPatientMoneyVersion((v) => v + 1);
  };

  const safeSearchResults = Array.isArray(searchResults) ? searchResults : [];
  const safePatientMoney =
    patientMoney &&
    typeof patientMoney === "object" &&
    Array.isArray(patientMoney.balances) &&
    patientMoney.targets &&
    Array.isArray(patientMoney.invoices) &&
    Array.isArray(patientMoney.receipts) &&
    Array.isArray(patientMoney.schedules)
      ? patientMoney
      : null;

  const liveCanCollect = Boolean(
    safePatientMoney &&
      (hasLiveEffective ? canCollectPayments && safePatientMoney.canCollect : safePatientMoney.canCollect),
  );
  const liveCanPrintOwn = Boolean(
    safePatientMoney &&
      (hasLiveEffective
        ? canPrintOwnReceipts && safePatientMoney.canPrintOwnReceipts
        : safePatientMoney.canPrintOwnReceipts),
  );

  useEffect(() => {
    if (!liveCanCollect && collectOpen) {
      setCollectOpen(false);
    }
  }, [liveCanCollect, collectOpen]);

  const selectedInvoice = safePatientMoney?.targets?.invoices?.find((item) => choice === `invoice-${item.id}`);
  const selectedPlan = safePatientMoney?.targets?.plans?.find((item) => choice === `plan-${item.id}`);
  const selectedOpening = safePatientMoney?.targets?.openings?.find((currency) => choice === `opening-${currency}`);

  return (
    <main dir="rtl" className="mx-auto max-w-6xl space-y-5 p-4 pb-24 lg:p-6 lg:pb-10">
      <PageHeader
        title="صندوق الاستقبال والوردية"
        subtitle="إدارة الوردية اليومية، التحصيل المباشر والأقساط المستحقة، الفواتير، والسندات الفردية للمريض."
      >
        <div className="flex flex-wrap items-center gap-2">
          {canReadShiftState && (
            <span
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-black ${
                shift
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : shift === null
                    ? "border-amber-200 bg-amber-50 text-amber-900"
                    : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${shift ? "bg-emerald-500" : "bg-amber-500"}`} />
              {shift ? `وردية مفتوحة #${shift}` : shift === null ? "لا توجد وردية مفتوحة" : "جارٍ التحقق من الوردية…"}
            </span>
          )}
          {canViewPatients && (
            <a
              href="/patients"
              className="inline-flex min-h-10 items-center rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-900 hover:bg-slate-50"
            >
              دليل المرضى
            </a>
          )}
          {canViewOperationalReports && (
            <a
              href="/reports"
              className="inline-flex min-h-10 items-center rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-navy-900 hover:bg-slate-50"
            >
              التقارير التشغيلية
            </a>
          )}
        </div>
      </PageHeader>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* القسم الأول: شباك التحصيل المباشر وحساب المريض */}
        <section
          aria-label="شباك التحصيل المباشر"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-black text-navy-900">💳 التحصيل المباشر وحساب المريض</h2>
              <p className="text-xs text-slate-500">
                ابحث عن المريض بالاسم أو رقم الملف أو الهاتف لتحصيل دفعة، سداد قسط مستحق، أو طباعة فاتورة وكشف حساب.
              </p>
            </div>
          </div>

          {canReadShiftState && !shift && shift !== undefined && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-950">
              ملاحظة: افتح الوردية من لوحة الصندوق المجاورة أولًا قبل تسجيل أي سند قبض جديد.
            </div>
          )}

          {!canSearchCashdesk ? (
            <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-950">
              {!canViewPatients
                ? "صلاحية عرض والبحث في ملفات المرضى غير مفعّلة لهذا الحساب."
                : "صلاحية الاطلاع على حساب ودفعات المريض غير مفعّلة لهذا الحساب."}
            </p>
          ) : (
            <>
              {/* بحث فوري عن المريض */}
              <div className="space-y-2">
                <label htmlFor="reception-cashdesk-patient-search" className="block text-xs font-bold text-navy-900">
                  اختيار مريض للتحصيل أو طباعة الحساب
                </label>
                <input
                  id="reception-cashdesk-patient-search"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="اكتب اسم المريض أو رقم الملف أو الهاتف…"
                  className="min-h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm text-navy-900 focus:border-brand-blue focus:bg-white focus:outline-none"
                />
                {searching && <p className="text-xs text-slate-500">جارٍ البحث…</p>}
                {searchError && (
                  <p role="alert" className="rounded-lg bg-rose-50 p-2 text-xs font-bold text-rose-800">
                    {searchError}
                  </p>
                )}
                {safeSearchResults.length > 0 && (
                  <ul className="max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                    {safeSearchResults.map((p) => {
                      const isSelected = selectedPatient?.id === p.id;
                      return (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPatient(p);
                              setLastReceiptId(null);
                              setChoice("");
                            }}
                            className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-start text-xs transition-colors hover:bg-slate-50 ${
                              isSelected ? "bg-brand-blue/5 font-black text-navy-900" : "text-slate-800"
                            }`}
                          >
                            <span className="font-bold text-navy-900">{p.fullName}</span>
                            <span className="flex items-center gap-2 text-[11px] text-slate-600">
                              <bdi className="rounded bg-slate-100 px-1.5 py-0.5 font-bold">#{p.patientNumber}</bdi>
                              {p.phone && <bdi dir="ltr">{p.phone}</bdi>}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* بطاقة المريض المختار للتحصيل */}
              {selectedPatient && typeof selectedPatient === "object" && "id" in selectedPatient && (
                <div className="space-y-4 rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-200/80 pb-3">
                    <div>
                      <h3 className="text-sm font-black text-navy-900">{selectedPatient.fullName}</h3>
                      <p className="text-xs text-slate-600">
                        رقم الملف <bdi>#{selectedPatient.patientNumber}</bdi>
                        {selectedPatient.phone ? ` · ${selectedPatient.phone}` : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {canViewPatients && (canViewInvoices || canViewPatientPayments || canViewPlans) && (
                        <a
                          href={`/patients/${selectedPatient.id}?tab=account`}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900 hover:bg-slate-50"
                        >
                          ملف الحساب والفواتير
                        </a>
                      )}
                      {canViewPatientPayments && (
                        <a
                          href={`/print/statement/${selectedPatient.id}`}
                          target="_blank"
                          rel="noopener"
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-navy-900 hover:bg-slate-50"
                        >
                          🖨️ كشف الحساب
                        </a>
                      )}
                    </div>
                  </div>

                  {patientMoneyLoading && <p className="text-xs text-slate-500">جارٍ تحميل رصيد المريض…</p>}
                  {patientMoneyError && (
                    <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-bold text-rose-900">
                      {patientMoneyError}
                    </p>
                  )}

                  {safePatientMoney && (
                    <>
                      {/* أرصدة المريض الفردية */}
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        {safePatientMoney.balances.map((row) => (
                          <div key={row.currency} className="rounded-xl border border-slate-200 bg-white p-3 text-xs">
                            <strong className="text-navy-900">{CURRENCY_LABEL[row.currency]}</strong>
                            <p className="mt-1 text-slate-600">
                              {row.dueMinor < 0 ? "رصيد دائن" : "المتبقي"}:{" "}
                              <strong className="text-navy-900">{formatMoney(Math.abs(row.dueMinor), row.currency)}</strong>
                            </p>
                            <p className="text-[11px] text-slate-500">
                              المطلوب الآن:{" "}
                              {row.scheduledDueMinor === null ? "مراجعة" : formatMoney(row.scheduledDueMinor, row.currency)}
                            </p>
                          </div>
                        ))}
                      </div>

                      {/* التحصيل المباشر */}
                      {!liveCanCollect ? (
                        <p className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
                          صلاحية التحصيل غير مفعّلة لهذا الموظف.
                        </p>
                      ) : (
                        <div className="flex flex-wrap items-end gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                          <label className="min-w-0 flex-[1_1_13rem] space-y-1 text-xs font-bold text-navy-900">
                            <span>وجهة الدفعة</span>
                            <select
                              value={choice}
                              onChange={(e) => setChoice(e.target.value)}
                              className="min-h-10 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-navy-900"
                            >
                              <option value="">اختر وجهة الدفعة</option>
                              <option value="account">على الحساب ({CURRENCY_LABEL[CLINIC_BASE_CURRENCY]})</option>
                              {safePatientMoney.targets.invoices.map((item) => (
                                <option key={item.id} value={`invoice-${item.id}`}>
                                  فاتورة #{item.id} · {CURRENCY_LABEL[item.currency]}
                                </option>
                              ))}
                              {safePatientMoney.targets.plans.map((item) => (
                                <option key={item.id} value={`plan-${item.id}`}>
                                  اتفاق #{item.id} · {CURRENCY_LABEL[item.currency]}
                                </option>
                              ))}
                              {safePatientMoney.targets.openings.map((currency) => (
                                <option key={currency} value={`opening-${currency}`}>
                                  رصيد سابق · {CURRENCY_LABEL[currency]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <button
                            type="button"
                            disabled={!choice || !shift}
                            onClick={() => setCollectOpen(true)}
                            className="inline-flex min-h-10 items-center rounded-xl bg-emerald-700 px-4 py-2 text-xs font-black text-white shadow-xs hover:bg-emerald-800 disabled:opacity-50"
                          >
                            تحصيل دفعة
                          </button>
                          <CollectPaymentModal
                            patientId={selectedPatient.id}
                            patientName={selectedPatient.fullName}
                            isOpen={collectOpen}
                            canPrintOwnReceipts={liveCanPrintOwn}
                            onClose={() => setCollectOpen(false)}
                            onSuccess={(receiptId) => {
                              setLastReceiptId(receiptId);
                              refreshSelectedPatient();
                            }}
                            presetInvoice={selectedInvoice && { id: selectedInvoice.id, baseCurrency: selectedInvoice.currency }}
                            presetPlanId={selectedPlan?.id}
                            presetOpeningCurrency={selectedOpening}
                            suggestedCurrency={selectedPlan?.currency}
                            suggestedMinor={selectedPlan?.dueNowMinor}
                          />
                        </div>
                      )}

                      {lastReceiptId && liveCanPrintOwn && safePatientMoney.receipts.some((r) => r.id === lastReceiptId && r.canPrint) && (
                        <a
                          role="status"
                          href={`/print/receipt/${lastReceiptId}?patientId=${selectedPatient.id}`}
                          target="_blank"
                          rel="noopener"
                          className="inline-flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-bold text-emerald-900 underline"
                        >
                          تم التحصيل بنجاح · طباعة سند القبض
                        </a>
                      )}

                      {/* الأقساط المستحقة على المريض */}
                      {safePatientMoney.schedules.length > 0 && (
                        <PatientLedger
                          patientId={selectedPatient.id}
                          receptionSchedules
                          receptionCanCollect={liveCanCollect}
                          receptionCanPrintOwnReceipts={liveCanPrintOwn}
                          onClinicalChange={refreshSelectedPatient}
                        />
                      )}

                      {/* فواتير وسندات المريض المختار */}
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {canViewInvoices && (
                          <details className="rounded-xl border border-slate-200 bg-white p-3">
                            <summary className="cursor-pointer text-xs font-black text-navy-900">
                              الفواتير ({safePatientMoney.invoices.length})
                            </summary>
                            <div className="mt-2 space-y-1.5 text-xs">
                              {safePatientMoney.invoices.length === 0 && <p className="text-slate-500">لا توجد فواتير.</p>}
                              {safePatientMoney.invoices.map((inv) => (
                                <div key={inv.id} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
                                  <span>
                                    <bdi className="font-bold">{inv.number}</bdi> · {formatMoney(inv.netMinor, inv.currency)}
                                  </span>
                                  <a
                                    href={`/print/invoice/${inv.id}`}
                                    target="_blank"
                                    rel="noopener"
                                    className="font-bold text-brand-blue underline"
                                  >
                                    طباعة
                                  </a>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}

                        <details className="rounded-xl border border-slate-200 bg-white p-3">
                          <summary className="cursor-pointer text-xs font-black text-navy-900">
                            السندات ({safePatientMoney.receipts.length})
                          </summary>
                          <div className="mt-2 space-y-1.5 text-xs">
                            {safePatientMoney.receipts.length === 0 && <p className="text-slate-500">لا توجد سندات.</p>}
                            {safePatientMoney.receipts.map((r) => (
                              <div key={r.id} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
                                <span>
                                  <bdi className="font-bold">{r.number}</bdi> · {formatMoney(r.amountMinor, r.currency)}
                                </span>
                                {liveCanPrintOwn && r.canPrint && (
                                  <a
                                    href={`/print/receipt/${r.id}?patientId=${selectedPatient.id}`}
                                    target="_blank"
                                    rel="noopener"
                                    className="font-bold text-brand-blue underline"
                                  >
                                    طباعة السند
                                  </a>
                                )}
                              </div>
                            ))}
                          </div>
                        </details>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        {/* القسم الثاني: إدارة وردية الصندوق (فتح وإقفال أعمى بلا كشف إجماليات) */}
        <section
          aria-label="إدارة وردية الصندوق"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs lg:col-span-5"
        >
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-black text-navy-900">
              {shift ? "🔒 إقفال وجرد الوردية" : "🔓 فتح وردية الصندوق"}
            </h2>
            <p className="text-xs text-slate-500">
              {shift
                ? "أدخل المبالغ المعدودة فعليًا في الدرج بكل عملة لإقفال الوردية (جرد أعمى)."
                : "أدخل الرصيد الافتتاحي للدرج بكل عملة لبدء استلام الدفعات."}
            </p>
          </div>

          {!canOperateShift ? (
            <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold text-amber-950">
              صلاحية تشغيل وردية الصندوق غير مفعّلة لهذا الحساب.
            </p>
          ) : shift === undefined ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">لم تُحسم حالة الوردية بعد.</p>
              <button
                type="button"
                onClick={() => setVersion((v) => v + 1)}
                className="min-h-10 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-navy-900 hover:bg-slate-50"
              >
                تحديث حالة الوردية
              </button>
            </div>
          ) : (
            <form key={shift ?? "new"} onSubmit={submitShift} className="space-y-3">
              <div className="space-y-2.5">
                {CURRENCIES.map((currency) => (
                  <label
                    key={currency}
                    className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs font-bold text-navy-900"
                  >
                    <span>{CURRENCY_BADGE[currency]}</span>
                    <input
                      name={currency}
                      inputMode="decimal"
                      defaultValue="0"
                      required
                      dir="ltr"
                      className="min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-bold text-navy-900 focus:border-brand-blue focus:outline-none"
                    />
                  </label>
                ))}
              </div>

              {shift && (
                <label className="block space-y-1 text-xs font-bold text-navy-900">
                  <span>
                    سبب فرق الجرد إن وجد {needsDifferenceReason && <span className="text-rose-700">(إلزامي لإتمام الإقفال)</span>}
                  </span>
                  <input
                    name="reason"
                    maxLength={300}
                    required={needsDifferenceReason}
                    placeholder="اكتب توضيحًا واضحًا إن وُجد فرق في الجرد…"
                    className={`min-h-10 w-full rounded-xl border px-3 py-2 text-xs ${
                      needsDifferenceReason ? "border-rose-400 bg-rose-50/40" : "border-slate-300 bg-white"
                    }`}
                  />
                </label>
              )}

              <button
                type="submit"
                disabled={busy}
                className={`min-h-11 w-full rounded-xl px-4 py-2.5 text-sm font-black shadow-xs transition-colors disabled:opacity-50 ${
                  shift
                    ? "bg-navy-900 text-white hover:bg-navy-800"
                    : "bg-brand-orange text-navy-950 hover:bg-orange-500"
                }`}
              >
                {busy ? "جارٍ التنفيذ…" : shift ? "إقفال الوردية" : "فتح الوردية"}
              </button>
            </form>
          )}

          {message && (
            <p
              role="status"
              className={`rounded-xl border p-3 text-xs font-bold ${
                isError
                  ? "border-rose-200 bg-rose-50 text-rose-900"
                  : "border-emerald-200 bg-emerald-50 text-emerald-900"
              }`}
            >
              {message}
            </p>
          )}

          <div className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
            <p className="font-bold text-navy-900">ضوابط الصندوق والخصوصية المالية:</p>
            <p className="mt-1">
              يعرض هذا الشباك حالة الوردية وحساب المريض المختار فقط، ولا يعرض إجماليات دخل المركز أو الأرباح أو عمولات الأطباء أو تقارير الخزينة.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
