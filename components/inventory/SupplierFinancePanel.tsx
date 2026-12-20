"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "@/components/SessionProvider";
import { formatMoney, parseAmount } from "@/lib/money";
import type { SupplierFinanceView } from "@/lib/inventory-domain/supplier-finance";
import styles from "./inventory.module.css";

const READ_ROLES = new Set(["admin", "accountant"]);
const field = "w-full min-w-0 rounded border border-blue-200 bg-white px-3 py-2 text-sm";

function opKey(prefix: string): string {
  const id = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${id}`.slice(0, 120);
}

export function SupplierFinancePanel({
  orderId: initialOrderId = "",
  initialView = null,
}: {
  orderId?: string;
  initialView?: SupplierFinanceView | null;
}) {
  const session = useSession();
  const allowed = Boolean(session && READ_ROLES.has(session.role));
  const isAdmin = session?.role === "admin";
  const [locale, setLocale] = useState<"ar" | "en">("ar");
  const en = locale === "en";
  const t = (ar: string, english: string) => (en ? english : ar);

  const [orderId, setOrderId] = useState(initialOrderId);
  const [activeOrderId, setActiveOrderId] = useState(initialOrderId);
  const [view, setView] = useState<SupplierFinanceView | null>(initialView);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  // PO advance form (admin-only)
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [advanceRate, setAdvanceRate] = useState("");
  const [advanceReason, setAdvanceReason] = useState("");

  useEffect(() => {
    if (!allowed || !activeOrderId || (initialView && refresh === 0 && activeOrderId === initialOrderId)) {
      return;
    }
    let alive = true;
    const abort = new AbortController();
    fetch(`/api/inventory/suppliers/finance?orderId=${encodeURIComponent(activeOrderId)}`, {
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.message ?? t("تعذّر تحميل مالية المورد.", "Unable to load supplier finance."));
        if (alive) {
          setView(body);
          setError("");
        }
      })
      .catch((e) => {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) {
          setView(null);
          setError(e instanceof Error ? e.message : t("تعذّر التحميل.", "Unable to load."));
        }
      });
    return () => {
      alive = false;
      abort.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, activeOrderId, refresh]);

  async function submitAdvance(e: FormEvent) {
    e.preventDefault();
    if (!isAdmin || !view || busy) return;
    setError("");
    setNotice("");
    const amountMinor = parseAmount(advanceAmount, view.currency);
    if (amountMinor === null || amountMinor <= 0 || advanceReason.trim().length < 3) {
      setError(t("أدخل مبلغًا صحيحًا وسببًا للدفعة المقدمة.", "Enter a valid amount and reason for the advance."));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "supplier.advance.record",
          operationKey: opKey("sup-adv"),
          advance: {
            id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : opKey("adv-id"),
            orderId: view.orderId,
            currency: view.currency,
            amountMinor,
            exchangeRate: view.currency === "YER" ? 1 : Number(advanceRate),
            reason: advanceReason.trim(),
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? t("تعذّر تسجيل الدفعة المقدمة.", "Could not record advance."));
      setNotice(t("تم تسجيل الدفعة المقدمة لأمر الشراء.", "Supplier advance recorded for purchase order."));
      setAdvanceAmount("");
      setAdvanceRate("");
      setAdvanceReason("");
      setRefresh((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("تعذّر التنفيذ.", "Operation failed."));
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return (
      <section className={styles.root} data-testid="supplier-finance-forbidden">
        <p role="alert" className={styles.feedback}>
          {t(
            "مالية الموردين وفواتيرهم والدفعات المقدمة محصورة في الإدارة والمحاسب فقط.",
            "Supplier finance, invoices and advances are restricted to administrators and accountants.",
          )}
        </p>
      </section>
    );
  }

  return (
    <section
      dir={en ? "ltr" : "rtl"}
      lang={locale}
      className={`${styles.root} space-y-5`}
      data-testid="supplier-finance-panel"
    >
      <div className={styles.toolbar}>
        <div>
          <h1 className={styles.title}>
            {t("مالية الموردين والدفعات المقدمة", "Supplier Finance & Advances")}
          </h1>
          <p className={styles.caption}>
            {t(
              "ترحيل الفواتير والإشعارات الدائنة والدفعات المقدمة — محصور في الإدارة والمحاسب (قراءة فقط للمحاسب).",
              "Invoice posting, credit notes & PO advances — restricted to Admin and read-only Accountant.",
            )}
          </p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.button}
            onClick={() => setLocale((v) => (v === "ar" ? "en" : "ar"))}
          >
            {en ? "العربية" : "English"}
          </button>
          <Link className={styles.button} href="/inventory/procurement/receiving">
            {t("الاستلام التشغيلي", "Operational receiving")}
          </Link>
        </div>
      </div>

      <form
        className={`${styles.panel} p-4 flex flex-wrap items-end gap-3`}
        onSubmit={(e) => {
          e.preventDefault();
          setActiveOrderId(orderId.trim());
          setRefresh((v) => v + 1);
        }}
      >
        <label className="flex-1 min-w-[240px] text-sm font-semibold">
          {t("معرّف أمر الشراء (UUID)", "Purchase Order ID (UUID)")}
          <input
            className={field}
            value={orderId}
            onChange={(e) => setOrderId(e.target.value)}
            placeholder="00000000-0000-4000-8000-000000000000"
          />
        </label>
        <button type="submit" className={`${styles.button} ${styles.primary}`}>
          {t("عرض كشف الأمر", "Load order finance")}
        </button>
      </form>

      {error ? <p role="alert" className={styles.feedback}>{error}</p> : null}
      {notice ? <p role="status" className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p> : null}

      {view ? (
        <>
          {!view.schemaReady ? (
            <p className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {t(
                "جداول ترحيل الفواتير والإشعارات الدائنة والدفعات المقدمة بانتظار اعتماد الترحيلات المقترحة.",
                "Supplier finance, returns and advances tables await coordinated migration approval.",
              )}
            </p>
          ) : null}

          <div className={styles.panel}>
            <h2 className={styles.panelHeading}>
              {view.supplierName} · <bdi>{view.currency}</bdi> · <bdi dir="ltr">{view.orderId.slice(0, 8)}</bdi>
            </h2>
            <div className="space-y-3 p-4">
              {view.invoices.length === 0 ? (
                <p className={styles.caption}>{t("لا توجد فواتير محفوظة لهذا الأمر.", "No invoices recorded for this order.")}</p>
              ) : (
                view.invoices.map((inv) => (
                  <article key={`${inv.invoiceId}:${inv.version}`} className={styles.item} data-testid="supplier-finance-invoice">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold">
                        {inv.invoiceNumber ?? t("فاتورة بلا رقم", "Unnumbered invoice")} · v{inv.version}
                      </h3>
                      <span className={styles.badge} data-state={inv.status === "unposted" ? "estimated" : "known"}>
                        {inv.status === "posted"
                          ? t("مستحق مُرحّل", "Payable posted")
                          : inv.status === "cancelled"
                            ? t("ملغاة ماليًا", "Financially cancelled")
                            : t("غير مُرحّلة", "Not posted")}
                      </span>
                    </div>
                    <p className="mt-1 text-sm">
                      {inv.nativeTotalMinor !== null
                        ? formatMoney(inv.nativeTotalMinor, inv.currency)
                        : t("القيمة غير مكتملة", "Incomplete amount")}
                    </p>
                    {inv.payableId ? (
                      <p className={styles.caption}>
                        {t("مستحق المورد", "Payable")} #{inv.payableId} · {t("المسدّد", "Settled")}:{" "}
                        {inv.settledMinor === null ? "—" : formatMoney(inv.settledMinor, inv.currency)}
                      </p>
                    ) : null}
                    {view.canMutate ? (
                      <p className={styles.caption}>
                        {inv.canPost ? t("جاهزة للترحيل بعد اعتماد المخطط.", "Ready to post after schema approval.") : null}
                      </p>
                    ) : null}
                  </article>
                ))
              )}
            </div>
          </div>

          <div className={styles.panel}>
            <h2 className={styles.panelHeading}>{t("الدفعات المقدمة لأمر الشراء", "Purchase Order Advances")}</h2>
            <div className="space-y-3 p-4">
              {view.advances.length === 0 ? (
                <p className={styles.caption}>{t("لا توجد دفعات مقدمة مسجّلة.", "No recorded PO advances.")}</p>
              ) : (
                view.advances.map((adv) => (
                  <article key={adv.id} className={styles.item}>
                    <p className="font-semibold">
                      {formatMoney(adv.amountMinor, adv.currency)} · {t("المتبقي غير المسوّى:", "Unsettled:")}{" "}
                      {formatMoney(adv.remainingMinor, adv.currency)}
                    </p>
                    <p className={styles.caption}>{adv.reason}</p>
                  </article>
                ))
              )}

              {view.canMutate ? (
                <form onSubmit={submitAdvance} className="space-y-3 border-t border-blue-100 pt-3" data-testid="supplier-advance-form">
                  <h3 className="text-sm font-semibold">{t("تسجيل دفعة مقدمة (إدارة فقط)", "Record PO Advance (Admin Only)")}</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-sm">
                      {t("المبلغ", "Amount")} ({view.currency})
                      <input className={field} inputMode="decimal" value={advanceAmount} disabled={busy} onChange={(e) => setAdvanceAmount(e.target.value)} />
                    </label>
                    {view.currency !== "YER" ? (
                      <label className="text-sm">
                        {t("سعر الصرف إلى YER", "FX rate to YER")}
                        <input className={field} inputMode="decimal" value={advanceRate} disabled={busy} onChange={(e) => setAdvanceRate(e.target.value)} />
                      </label>
                    ) : null}
                  </div>
                  <label className="block text-sm">
                    {t("سبب الدفعة المقدمة", "Advance reason")}
                    <input className={field} value={advanceReason} disabled={busy} maxLength={2000} onChange={(e) => setAdvanceReason(e.target.value)} />
                  </label>
                  <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={busy || !view.schemaReady}>
                    {t("تسجيل الدفعة المقدمة", "Record advance")}
                  </button>
                </form>
              ) : (
                <p className={styles.caption} data-testid="supplier-finance-readonly">
                  {t("عرض محاسبي للقراءة فقط — لا تتاح عمليات الترحيل أو الصرف.", "Read-only accountant view — posting and disbursement controls are hidden.")}
                </p>
              )}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
