"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "@/components/SessionProvider";
import { financeAccessFor } from "@/lib/finance-permissions";
import { formatMoney, parseAmount } from "@/lib/money";
import type { SupplierFinanceInvoiceView, SupplierFinanceView } from "@/lib/inventory-domain/supplier-finance";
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
  const access = session?.role === "admin" ? (session.isOwner === true || session.effectivePermissions?.canManageSupplierFinance !== false)
    : session?.role === "accountant" && session.effectivePermissions?.canViewClinicFinance !== false &&
      financeAccessFor(session.role, session.permissions?.financeAccess).viewSuppliers;
  return <SupplierFinancePanelContent key={`${session?.username}:${session?.role}:${access}`}
    orderId={initialOrderId} initialView={access ? initialView : null} />;
}
function SupplierFinancePanelContent({orderId: initialOrderId, initialView}: {orderId: string; initialView: SupplierFinanceView | null}) {
  const session = useSession();
  const allowed = Boolean(session && READ_ROLES.has(session.role) &&
    (session.role === "admin" ? session.isOwner === true || session.effectivePermissions?.canManageSupplierFinance !== false
      : session.effectivePermissions?.canViewClinicFinance !== false && financeAccessFor(session.role, session.permissions?.financeAccess).viewSuppliers));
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

  // Invoice transition reasons keyed by invoiceId
  const [invoiceReasons, setInvoiceReasons] = useState<Record<string, string>>({});

  // Partial return / credit note form (admin-only)
  const [returnInvoiceId, setReturnInvoiceId] = useState("");
  const [returnInvoiceLineId, setReturnInvoiceLineId] = useState("");
  const [returnReceiptLineId, setReturnReceiptLineId] = useState("");
  const [returnQuantity, setReturnQuantity] = useState("");
  const [returnCreditNote, setReturnCreditNote] = useState("");
  const [returnCreditMinor, setReturnCreditMinor] = useState("");
  const [returnReason, setReturnReason] = useState("");

  // PO advance form (admin-only)
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [advanceRate, setAdvanceRate] = useState("");
  const [advanceReason, setAdvanceReason] = useState("");

  // Advance settlement form (admin-only)
  const [settleAdvanceId, setSettleAdvanceId] = useState("");
  const [settleInvoiceId, setSettleInvoiceId] = useState("");
  const [settleAmountMinor, setSettleAmountMinor] = useState("");
  const [settleReason, setSettleReason] = useState("");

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

  async function submitInvoiceAction(inv: SupplierFinanceInvoiceView, command: "invoice.post" | "invoice.cancel") {
    if (!isAdmin || !view || busy) return;
    const reason = (invoiceReasons[inv.invoiceId] ?? "").trim();
    if (reason.length < 3) {
      setError(t("أدخل سببًا لا يقل عن 3 أحرف لتنفيذ العملية.", "Enter a reason of at least 3 characters."));
      return;
    }
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const res = await fetch("/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command,
          operationKey: opKey(command === "invoice.post" ? "inv-post" : "inv-cancel"),
          invoice: {
            invoiceId: inv.invoiceId,
            expectedVersion: inv.version,
            expectedDigest: inv.digest,
            reason,
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? t("تعذّر تنفيذ عملية الفاتورة.", "Invoice operation failed."));
      setNotice(
        command === "invoice.post"
          ? t("تم ترحيل الفاتورة وإنشاء مستحق المورد.", "Invoice posted and supplier payable created.")
          : t("تم إلغاء الفاتورة المرحّلة ماليًا.", "Posted invoice financially cancelled."),
      );
      setInvoiceReasons((prev) => ({ ...prev, [inv.invoiceId]: "" }));
      setRefresh((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("تعذّر التنفيذ.", "Operation failed."));
    } finally {
      setBusy(false);
    }
  }

  async function submitReturn(e: FormEvent) {
    e.preventDefault();
    if (!isAdmin || !view || busy) return;
    setError("");
    setNotice("");
    const inv = view.invoices.find((row) => row.invoiceId === returnInvoiceId && row.canReturn);
    const creditMinor = Number(returnCreditMinor);
    if (
      !inv ||
      !returnInvoiceLineId.trim() ||
      !returnReceiptLineId.trim() ||
      !returnQuantity.trim() ||
      !returnCreditNote.trim() ||
      !Number.isSafeInteger(creditMinor) ||
      creditMinor <= 0 ||
      returnReason.trim().length < 3
    ) {
      setError(t("أكمل حقول المرتجع الجزئي والإشعار الدائن وسببًا لا يقل عن 3 أحرف.", "Complete all partial return / credit note fields and a reason of at least 3 characters."));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "invoice.return",
          operationKey: opKey("inv-ret"),
          invoice: {
            invoiceId: inv.invoiceId,
            expectedVersion: inv.version,
            expectedDigest: inv.digest,
            reason: returnReason.trim(),
            returnLine: {
              invoiceLineId: returnInvoiceLineId.trim(),
              receiptLineId: returnReceiptLineId.trim(),
              quantity: returnQuantity.trim(),
              creditNote: returnCreditNote.trim(),
              creditMinor,
            },
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? t("تعذّر تسجيل المرتجع الجزئي.", "Could not record partial return."));
      setNotice(t("تم تسجيل المرتجع الجزئي والإشعار الدائن.", "Partial return and credit note recorded."));
      setReturnInvoiceLineId("");
      setReturnReceiptLineId("");
      setReturnQuantity("");
      setReturnCreditNote("");
      setReturnCreditMinor("");
      setReturnReason("");
      setRefresh((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("تعذّر التنفيذ.", "Operation failed."));
    } finally {
      setBusy(false);
    }
  }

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

  async function submitSettleAdvance(e: FormEvent) {
    e.preventDefault();
    if (!isAdmin || !view || busy) return;
    setError("");
    setNotice("");
    const amountMinor = Number(settleAmountMinor);
    if (
      !settleAdvanceId.trim() ||
      !settleInvoiceId.trim() ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0 ||
      settleReason.trim().length < 3
    ) {
      setError(t("أكمل حقول تسوية الدفعة المقدمة وسببًا لا يقل عن 3 أحرف.", "Complete advance settlement fields and a reason of at least 3 characters."));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/inventory/suppliers/finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "supplier.advance.settle",
          operationKey: opKey("adv-settle"),
          settlement: {
            id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : opKey("settle-id"),
            advanceId: settleAdvanceId.trim(),
            invoiceId: settleInvoiceId.trim(),
            amountMinor,
            reason: settleReason.trim(),
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? t("تعذّر تسوية الدفعة المقدمة.", "Could not settle advance."));
      setNotice(t("تمت تسوية الدفعة المقدمة على مستحق الفاتورة.", "Advance settled against invoice payable."));
      setSettleAmountMinor("");
      setSettleReason("");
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

  const returnableInvoices = view ? view.invoices.filter((inv) => inv.status === "posted") : [];
  const openAdvances = view ? view.advances.filter((adv) => adv.remainingMinor > 0) : [];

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
                    {view.canMutate && (inv.canPost || inv.canCancel) ? (
                      <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-blue-100 pt-3" data-testid="supplier-invoice-actions">
                        <label className="flex-1 min-w-[200px] text-xs font-semibold">
                          {t("سبب الترحيل / الإلغاء (3 أحرف على الأقل)", "Posting / cancellation reason (min 3 chars)")}
                          <input
                            className={field}
                            value={invoiceReasons[inv.invoiceId] ?? ""}
                            disabled={busy}
                            maxLength={2000}
                            onChange={(e) => setInvoiceReasons((prev) => ({ ...prev, [inv.invoiceId]: e.target.value }))}
                          />
                        </label>
                        {inv.canPost ? (
                          <button
                            type="button"
                            className={`${styles.button} ${styles.primary}`}
                            disabled={busy}
                            data-testid="supplier-invoice-post-btn"
                            onClick={() => void submitInvoiceAction(inv, "invoice.post")}
                          >
                            {t("تعديل/إرسال ترحيل الفاتورة", "Revise / Post Invoice")}
                          </button>
                        ) : null}
                        {inv.canCancel ? (
                          <button
                            type="button"
                            className={styles.button}
                            disabled={busy}
                            data-testid="supplier-invoice-cancel-btn"
                            onClick={() => void submitInvoiceAction(inv, "invoice.cancel")}
                          >
                            {t("إلغاء فاتورة مرحّلة", "Cancel Posted Invoice")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                ))
              )}

              {view.canMutate ? (
                <form onSubmit={submitReturn} className="space-y-3 border-t border-blue-100 pt-3" data-testid="supplier-return-form">
                  <h3 className="text-sm font-semibold">{t("مرتجع جزئي / إشعار دائن", "Partial Return / Credit Note")}</h3>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-sm">
                      {t("الفاتورة المرحّلة", "Posted invoice")}
                      <select
                        className={field}
                        value={returnInvoiceId}
                        disabled={busy}
                        onChange={(e) => setReturnInvoiceId(e.target.value)}
                      >
                        <option value="">{t("اختر فاتورة مرحّلة", "Select posted invoice")}</option>
                        {returnableInvoices.filter((i) => i.canReturn).map((i) => (
                          <option key={i.invoiceId} value={i.invoiceId}>
                            {i.invoiceNumber ?? i.invoiceId.slice(0, 8)} · v{i.version}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-sm">
                      {t("معرّف بند الفاتورة (invoiceLineId)", "Invoice line ID")}
                      <input className={field} value={returnInvoiceLineId} disabled={busy} maxLength={100} onChange={(e) => setReturnInvoiceLineId(e.target.value)} />
                    </label>
                    <label className="text-sm">
                      {t("معرّف شريحة الاستلام (receiptLineId)", "Receipt line ID")}
                      <input className={field} value={returnReceiptLineId} disabled={busy} maxLength={100} onChange={(e) => setReturnReceiptLineId(e.target.value)} />
                    </label>
                    <label className="text-sm">
                      {t("الكمية المرتجعة", "Return quantity")}
                      <input className={field} inputMode="decimal" value={returnQuantity} disabled={busy} onChange={(e) => setReturnQuantity(e.target.value)} />
                    </label>
                    <label className="text-sm">
                      {t("رقم الإشعار الدائن (creditNote)", "Credit note number")}
                      <input className={field} value={returnCreditNote} disabled={busy} maxLength={100} onChange={(e) => setReturnCreditNote(e.target.value)} />
                    </label>
                    <label className="text-sm">
                      {t("قيمة الإشعار بالوحدة الصغرى (creditMinor)", "Credit amount (minor units)")}
                      <input className={field} inputMode="numeric" value={returnCreditMinor} disabled={busy} onChange={(e) => setReturnCreditMinor(e.target.value)} />
                    </label>
                  </div>
                  <label className="block text-sm">
                    {t("سبب المرتجع / الإشعار الدائن", "Return / credit reason")}
                    <input className={field} value={returnReason} disabled={busy} maxLength={2000} onChange={(e) => setReturnReason(e.target.value)} />
                  </label>
                  <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={busy || !view.schemaReady}>
                    {t("تسجيل مرتجع جزئي / إشعار دائن", "Record partial return / credit note")}
                  </button>
                </form>
              ) : null}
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
                <>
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

                  <form onSubmit={submitSettleAdvance} className="space-y-3 border-t border-blue-100 pt-3" data-testid="supplier-advance-settle-form">
                    <h3 className="text-sm font-semibold">{t("تسوية دفعة مقدمة", "Settle PO Advance")}</h3>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="text-sm">
                        {t("الدفعة المقدمة (advanceId)", "Advance ID")}
                        <select className={field} value={settleAdvanceId} disabled={busy} onChange={(e) => setSettleAdvanceId(e.target.value)}>
                          <option value="">{t("اختر دفعة مقدمة", "Select advance")}</option>
                          {openAdvances.map((adv) => (
                            <option key={adv.id} value={adv.id}>
                              {adv.id.slice(0, 8)} · {formatMoney(adv.remainingMinor, adv.currency)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm">
                        {t("الفاتورة المرحّلة (invoiceId)", "Posted invoice ID")}
                        <select className={field} value={settleInvoiceId} disabled={busy} onChange={(e) => setSettleInvoiceId(e.target.value)}>
                          <option value="">{t("اختر فاتورة مرحّلة", "Select posted invoice")}</option>
                          {returnableInvoices.map((inv) => (
                            <option key={inv.invoiceId} value={inv.invoiceId}>
                              {inv.invoiceNumber ?? inv.invoiceId.slice(0, 8)} · #{inv.payableId}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm">
                        {t("مبلغ التسوية بالوحدة الصغرى (amountMinor)", "Settlement amount (minor units)")}
                        <input className={field} inputMode="numeric" value={settleAmountMinor} disabled={busy} onChange={(e) => setSettleAmountMinor(e.target.value)} />
                      </label>
                      <label className="text-sm">
                        {t("سبب التسوية", "Settlement reason")}
                        <input className={field} value={settleReason} disabled={busy} maxLength={2000} onChange={(e) => setSettleReason(e.target.value)} />
                      </label>
                    </div>
                    <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={busy || !view.schemaReady}>
                      {t("تسوية دفعة مقدمة", "Settle advance")}
                    </button>
                  </form>
                </>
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
