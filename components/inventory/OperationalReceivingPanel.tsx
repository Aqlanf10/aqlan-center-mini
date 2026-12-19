"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "@/components/SessionProvider";
import type { OperationalReceivingWorkbenchView } from "@/lib/inventory-domain/receiving-operations";
import styles from "./inventory.module.css";

function opKey(prefix: string): string {
  const id = typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${id}`.slice(0, 120);
}

const ALLOWED_ROLES = new Set(["admin", "reception", "doctor"]);
const field = "block mt-1 w-full rounded border border-blue-100 bg-white p-2 text-sm";

export function OperationalReceivingPanel({
  initialData,
}: {
  initialData?: OperationalReceivingWorkbenchView | null;
}) {
  const session = useSession();
  const allowed = Boolean(session && ALLOWED_ROLES.has(session.role));
  const [locale, setLocale] = useState<"ar" | "en">("ar");
  const t = (ar: string, en: string) => (locale === "ar" ? ar : en);

  const [data, setData] = useState<OperationalReceivingWorkbenchView | null>(initialData ?? null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [orderOffset, setOrderOffset] = useState(0);
  const [selectedOrderId, setSelectedOrderId] = useState(initialData?.orders[0]?.id ?? "");

  // Partial return request form (strictly quantity-only — NO credit amount or pricing)
  const [returnLineId, setReturnLineId] = useState("");
  const [returnQty, setReturnQty] = useState("");
  const [returnReason, setReturnReason] = useState("");

  useEffect(() => {
    if (!allowed || (initialData && refresh === 0 && orderOffset === 0)) return;
    let alive = true;
    const abort = new AbortController();
    fetch(`/api/inventory/procurement/receiving?orderOffset=${orderOffset}`, {
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.message ?? "تعذّر تحميل بيانات الاستلام.");
        if (alive) {
          setData(body);
          setError("");
          if (!selectedOrderId && body.orders?.length) setSelectedOrderId(body.orders[0].id);
        }
      })
      .catch((e) => {
        if (alive && !(e instanceof DOMException && e.name === "AbortError")) {
          setError(e instanceof Error ? e.message : "تعذّر التحميل.");
        }
      });
    return () => {
      alive = false;
      abort.abort();
    };
  }, [allowed, initialData, refresh, orderOffset, selectedOrderId]);

  const selectedOrder = data?.orders.find((o) => o.id === selectedOrderId) ?? data?.orders[0] ?? null;
  const orderReceipts = selectedOrder
    ? (data?.receipts.filter((r) => r.orderId === selectedOrder.id) ?? [])
    : [];
  const returnableReceipts = orderReceipts.filter(
    (r) => r.disposition === "accepted" && Number(r.returnableBaseQuantity) > 0,
  );

  async function submitReturnRequest(e: FormEvent) {
    e.preventDefault();
    if (!data?.canRecord || busy || !returnLineId || !returnQty.trim() || returnReason.trim().length < 3) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/inventory/procurement/receiving", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "return.request",
          operationKey: opKey("op-ret"),
          returnRequest: {
            receiptLineId: returnLineId,
            quantity: returnQty.trim(),
            reason: returnReason.trim(),
          },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.message ?? "تعذّر تسجيل طلب المرتجع.");
      setNotice(
        t(
          "تم تسجيل طلب المرتجع التشغيلي بالكمية فقط وبانتظار مراجعة المالية لإشعار المورد.",
          "Operational return request recorded by quantity only; awaiting finance credit note review.",
        ),
      );
      setReturnLineId("");
      setReturnQty("");
      setReturnReason("");
      setRefresh((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر التنفيذ.");
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return (
      <section className={styles.root} data-testid="operational-receiving-forbidden">
        <p role="alert" className={styles.feedback}>
          {t("لا تملك صلاحية عرض الاستلام التشغيلي.", "You are not authorized to view operational receiving.")}
        </p>
      </section>
    );
  }

  return (
    <section
      dir={locale === "ar" ? "rtl" : "ltr"}
      lang={locale}
      className={`${styles.root} space-y-5`}
      data-testid="operational-receiving-panel"
    >
      <div className={styles.toolbar}>
        <div>
          <h1 className={styles.title}>
            {t("الاستلام والفحص والمرتجع التشغيلي", "Operational Receiving, Inspection & Returns")}
          </h1>
          <p className={styles.caption}>
            {t(
              "كميات ومواقع ودفعات وصلاحية فقط — الأسعار والاعتماد المالي محجوبة عن هذه الشاشة.",
              "Quantities, locations, lots & expiry only — pricing and financial approvals are excluded from this screen.",
            )}
          </p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.button}
            onClick={() => setLocale((v) => (v === "ar" ? "en" : "ar"))}
          >
            {locale === "ar" ? "English" : "العربية"}
          </button>
          <Link className={styles.button} href="/inventory/procurement">
            {t("طلبات المواد", "Material requests")}
          </Link>
          {session?.role === "admin" ? (
            <Link className={styles.button} href="/inventory/suppliers">
              {t("مالية الموردين", "Supplier finance")}
            </Link>
          ) : null}
        </div>
      </div>

      {error ? <p role="alert" className={styles.feedback}>{error}</p> : null}
      {notice ? <p role="status" className="rounded border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p> : null}

      {!data ? (
        <p role="status" className={styles.feedback}>{t("جارٍ تحميل أوامر التوريد…", "Loading purchase orders…")}</p>
      ) : (
        <>
          <div className={styles.panel}>
            <h2 className={styles.panelHeading}>{t("أوامر التوريد (كميات فقط)", "Supply Orders (Quantities Only)")}</h2>
            <div className={styles.items}>
              {data.orders.length === 0 ? (
                <p className={styles.caption}>{t("لا توجد أوامر توريد حالية.", "No supply orders available.")}</p>
              ) : (
                data.orders.map((order) => (
                  <article key={order.id} className={styles.item}>
                    <h3 className="font-semibold">
                      {t("أمر", "Order")} <bdi dir="ltr">{order.id.slice(0, 8)}</bdi> · {order.supplierName}
                    </h3>
                    <p className={styles.caption}>
                      {order.lines.length} {t("بنود", "lines")} · v{order.version}
                    </p>
                    <button
                      type="button"
                      className={`${styles.button} mt-2`}
                      onClick={() => setSelectedOrderId(order.id)}
                    >
                      {t("عرض الكميات والاستلامات", "View quantities & receipts")}
                    </button>
                  </article>
                ))
              )}
            </div>
            <div className={`${styles.actions} ${styles.note}`}>
              <button
                type="button"
                className={styles.button}
                disabled={orderOffset === 0}
                onClick={() => setOrderOffset((v) => Math.max(0, v - 20))}
              >
                {t("السابق", "Previous")}
              </button>
              <button
                type="button"
                className={styles.button}
                disabled={!data.hasMoreOrders}
                onClick={() => setOrderOffset((v) => v + 20)}
              >
                {t("التالي", "Next")}
              </button>
            </div>
          </div>

          {selectedOrder ? (
            <>
              <div className={styles.panel} data-testid="operational-order-lines">
                <h2 className={styles.panelHeading}>
                  {t("تفاصيل الكميات للأمر", "Quantity Details for Order")} <bdi dir="ltr">{selectedOrder.id.slice(0, 8)}</bdi>
                </h2>
                <div className={styles.items}>
                  {selectedOrder.lines.map((line) => (
                    <article key={line.id} className={styles.item}>
                      <h3 className="font-semibold">{line.itemName}</h3>
                      <p className="text-sm">
                        {t("المطلوب:", "Ordered:")} <bdi>{line.orderedBaseQuantity} {line.baseUnit}</bdi> ·{" "}
                        {t("المقبول:", "Accepted:")} <bdi>{line.acceptedBaseQuantity} {line.baseUnit}</bdi>
                      </p>
                      <p className={styles.caption}>
                        {t("المحجور:", "Quarantined:")} <bdi>{line.quarantinedBaseQuantity}</bdi> ·{" "}
                        {t("المرتجع:", "Returned:")} <bdi>{line.returnedBaseQuantity}</bdi> ·{" "}
                        {t("المتبقي:", "Remaining:")} <bdi>{line.remainingSupplyBaseQuantity} {line.baseUnit}</bdi>
                      </p>
                    </article>
                  ))}
                </div>
              </div>

              {data.canRecord ? (
                <form
                  onSubmit={submitReturnRequest}
                  className={`${styles.panel} p-4 space-y-3`}
                  data-testid="operational-return-form"
                  noValidate
                >
                  <h2 className={styles.title}>
                    {t("طلب مرتجع جزئي تشغيلي (بلا تسعير)", "Operational Partial Return Request (No Pricing)")}
                  </h2>
                  <p className={styles.caption}>
                    {t(
                      "يُسجّل طلب الإرجاع بالكمية فقط؛ إصدار الإشعار الدائن وتعديل مستحق المورد يتمّان من شاشة المالية.",
                      "Records physical return request by quantity only; credit notes and payable adjustments happen in Finance.",
                    )}
                  </p>
                  {returnableReceipts.length === 0 ? (
                    <p className={styles.caption}>
                      {t("لا توجد دفعات مقبولة متاحة للإرجاع في هذا الأمر.", "No accepted receipt lots available for return on this order.")}
                    </p>
                  ) : (
                    <>
                      <label className="block text-sm">
                        {t("دفعة الاستلام المقبولة", "Accepted receipt lot")}
                        <select
                          aria-label={t("دفعة الاستلام المقبولة", "Accepted receipt lot")}
                          className={field}
                          value={returnLineId}
                          disabled={busy}
                          onChange={(e) => setReturnLineId(e.target.value)}
                        >
                          <option value="">{t("اختر دفعة", "Select lot")}</option>
                          {returnableReceipts.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.itemName} · LOT {r.lotCode ?? "—"} · {t("متاح للإرجاع", "Returnable")} {r.returnableBaseQuantity} {r.baseUnit}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block text-sm">
                        {t("الكمية المرتجعة (بالوحدة الأساسية)", "Returned quantity (base unit)")}
                        <input
                          className={field}
                          inputMode="decimal"
                          value={returnQty}
                          disabled={busy}
                          onChange={(e) => setReturnQty(e.target.value)}
                        />
                      </label>
                      <label className="block text-sm">
                        {t("سبب الإرجاع التشغيلي", "Operational return reason")}
                        <input
                          className={field}
                          value={returnReason}
                          disabled={busy}
                          maxLength={2000}
                          onChange={(e) => setReturnReason(e.target.value)}
                        />
                      </label>
                      <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={busy}>
                        {t("إرسال طلب المرتجع للمالية", "Send return request to finance")}
                      </button>
                    </>
                  )}
                </form>
              ) : (
                <p className={styles.note} data-testid="operational-readonly-notice">
                  {t(
                    "عرض تشغيلي للقراءة فقط — لا تتاح تعديلات الاستلام أو أي بيانات مالية.",
                    "Read-only operational view — receiving mutations and all financial data are hidden.",
                  )}
                </p>
              )}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
