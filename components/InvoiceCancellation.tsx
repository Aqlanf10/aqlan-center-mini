"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "@/components/Modal";
import { ActionButton } from "@/components/PageHeader";
import { CURRENCY_LABEL, formatMoney, isCurrency, type Currency } from "@/lib/money";
import { readInvoiceCommandResponse } from "@/lib/invoice-command-transport";

const linkLabels = {
  payment: "سند دفع أو قبض",
  agreement: "اتفاق مالي",
  installments: "جدول أقساط",
  lab: "أمر مختبر",
  clinical: "سجل سريري",
  accounting: "قيد أو تسوية محاسبية",
};
type LinkKind = keyof typeof linkLabels;
const kinds = Object.keys(linkLabels) as LinkKind[];
interface Review {
  id: number;
  invoiceNumber: string;
  status: "open" | "paid" | "cancelled";
  netMinor: number;
  currency: Currency;
  links: Record<LinkKind, boolean>;
  periodLocked: boolean;
  canCancel: boolean;
  guidance: string | null;
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
function isReview(value: unknown, id: number): value is Review {
  if (
    !isRecord(value) ||
    value.id !== id ||
    typeof value.invoiceNumber !== "string" ||
    !value.invoiceNumber.trim() ||
    !["open", "paid", "cancelled"].includes(String(value.status)) ||
    !Number.isSafeInteger(value.netMinor) ||
    Number(value.netMinor) < 0 ||
    !isCurrency(value.currency) ||
    typeof value.canCancel !== "boolean" ||
    typeof value.periodLocked !== "boolean" ||
    (value.guidance !== null && typeof value.guidance !== "string") ||
    !isRecord(value.links)
  )
    return false;
  const links = value.links;
  return kinds.every((key) => typeof links[key] === "boolean");
}
const isCancellable = (review: Review) =>
  review.canCancel && review.status === "open" && !review.periodLocked && !kinds.some((k) => review.links[k]);
async function readCurrent(id: number): Promise<Review> {
  const { response, payload } = await readInvoiceCommandResponse((signal) =>
    fetch(`/api/invoices/${id}?view=cancellation`, { cache: "no-store", signal }),
  );
  if (!response.ok)
    throw new Error(
      isRecord(payload) && typeof payload.message === "string"
        ? payload.message
        : "تعذّر عرض مراجعة الإلغاء.",
    );
  if (!isReview(payload, id)) throw new Error("تعذّر التحقق من بيانات الفاتورة. أعد تحميل المراجعة.");
  return payload;
}
const sameInvoice = (a: Review, b: Review) =>
  a.id === b.id &&
  a.invoiceNumber === b.invoiceNumber &&
  a.currency === b.currency &&
  a.netMinor === b.netMinor;

export function InvoiceCancellation({
  invoiceId,
  invoiceNumber,
  disabled = false,
  onDone,
  onPermissionDenied,
}: {
  invoiceId?: number;
  invoiceNumber?: string;
  disabled?: boolean;
  onDone?: (message: string) => void;
  onPermissionDenied?: () => void;
}) {
  const uid = useId();
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const active = useRef<boolean>(false),
    lock = useRef(false),
    generation = useRef(0);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const valid = (attempt: number) => active.current && generation.current === attempt;

  async function load(id: number, afterUncertain = false) {
    if (lock.current) return;
    const attempt = ++generation.current;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    setReview(null);
    try {
      const next = await readCurrent(id);
      if (!valid(attempt)) return;
      if (invoiceNumber && next.invoiceNumber !== invoiceNumber)
        throw new Error("تغيّرت هوية الفاتورة. حدّث كشف الحساب.");
      setReview(next);
      setUncertain(false);
      if (afterUncertain && next.status === "cancelled") {
        const message = `الفاتورة ${next.invoiceNumber} ملغاة بحسب سجل الفواتير.`;
        setNotice(message);
        onDone?.(message);
      }
    } catch (cause) {
      if (valid(attempt)) {
        const msg = cause instanceof Error ? cause.message : "تعذّر التحقق من حالة الفاتورة.";
        setError(msg);
        if (msg.includes("لا تملك إذن")) onPermissionDenied?.();
      }
    } finally {
      if (valid(attempt)) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  function open() {
    if (lock.current || disabled) return;
    const id = invoiceId ?? Number(input);
    if (!Number.isSafeInteger(id) || id < 1) return;
    setSelected(id);
    setReason("");
    setUncertain(false);
    void load(id);
  }
  function close() {
    if (lock.current) return;
    generation.current++;
    setSelected(null);
    setReview(null);
    setReason("");
    setError("");
    setUncertain(false);
  }

  async function cancel() {
    const note = reason.trim();
    if (
      !review ||
      lock.current ||
      disabled ||
      uncertain ||
      !isCancellable(review) ||
      note.length < 3 ||
      note.length > 300
    )
      return;
    const attempt = ++generation.current;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { response, payload } = await readInvoiceCommandResponse((signal) =>
        fetch(`/api/invoices/${review.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          signal,
          body: JSON.stringify({ status: "cancelled", reason: note, confirmed: true }),
        }),
      );
      if (!valid(attempt)) return;
      if (!response.ok) {
        if (response.status >= 500) throw new Error();
        const fresh =
          isRecord(payload) && isReview(payload.review, review.id) && sameInvoice(review, payload.review)
            ? payload.review
            : null;
        setReview(fresh);
        const msg =
          isRecord(payload) && typeof payload.message === "string"
            ? payload.message
            : "رُفض إلغاء الفاتورة. أعد تحميل المراجعة.";
        setError(msg);
        if (response.status === 403) onPermissionDenied?.();
        return;
      }
      if (
        !isRecord(payload) ||
        payload.id !== review.id ||
        payload.invoiceNumber !== review.invoiceNumber ||
        payload.status !== "cancelled" ||
        !isRecord(payload.cancellation) ||
        payload.cancellation.reason !== note ||
        payload.cancellation.currency !== review.currency ||
        payload.cancellation.impactMinor !== -review.netMinor
      )
        throw new Error();
      const fresh = await readCurrent(review.id);
      if (!valid(attempt)) return;
      if (!sameInvoice(review, fresh) || fresh.status !== "cancelled") throw new Error();
      setReview(fresh);
      setReason("");
      const message = `تم إلغاء الفاتورة ${review.invoiceNumber}. انخفض المستحق بمقدار ${formatMoney(review.netMinor, review.currency)}.`;
      setNotice(message);
      onDone?.(message);
    } catch {
      if (valid(attempt)) {
        setUncertain(true);
        setError("تعذّر التحقق من نتيجة الإلغاء. تحقّق من السجل قبل اتخاذ إجراء آخر.");
      }
    } finally {
      if (valid(attempt)) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  const trigger = (
    <button
      type="button"
      data-testid={invoiceId ? `cancel-mistaken-invoice-${invoiceId}` : "cancel-mistaken-invoice-lookup"}
      onClick={open}
      disabled={
        disabled ||
        busy ||
        (!invoiceId && (!/^\d+$/.test(input) || Number(input) < 1 || !Number.isSafeInteger(Number(input))))
      }
      className="inline-flex min-h-11 items-center justify-center rounded-xl border border-danger-300 bg-white px-3 text-sm font-bold text-danger-700 hover:bg-danger-50 disabled:opacity-50"
    >
      إلغاء فاتورة بالخطأ
    </button>
  );
  return (
    <>
      {invoiceId ? (
        trigger
      ) : (
        <section
          aria-label="مراجعة إلغاء فاتورة"
          className="rounded-2xl border border-slate-200 bg-white p-4 shadow-card"
        >
          <h2 className="font-bold text-navy-900">مراجعة إلغاء فاتورة</h2>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label htmlFor={uid + "-lookup"} className="block text-sm font-semibold text-slate-700">
              رقم الفاتورة في النظام
              <input
                id={uid + "-lookup"}
                type="text"
                dir="ltr"
                inputMode="numeric"
                autoComplete="off"
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  setNotice("");
                }}
                className="mt-1 block min-h-11 w-44 max-w-full rounded-xl border border-slate-300 px-3 text-end"
              />
            </label>
            {trigger}
          </div>
          {notice && selected === null && (
            <p role="status" className="mt-3 text-sm text-success-900">
              {notice}
            </p>
          )}
        </section>
      )}
      {selected !== null && (
        <Modal labelledBy={uid + "-title"} busy={busy} onClose={close} initialFocus="[data-close-invoice]">
          <section
            dir="rtl"
            className="my-auto max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5 shadow-raised"
          >
            <header className="border-b border-slate-200 pb-3">
              <h2 id={uid + "-title"} className="text-lg font-bold text-navy-900">
                إلغاء فاتورة بالخطأ
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                رقم الفاتورة في النظام · <bdi>{selected}</bdi>
              </p>
            </header>
            {busy && (
              <p role="status" className="mt-3 text-sm text-slate-600">
                {review ? "جارٍ التحقق من الفاتورة…" : "جارٍ تحميل الفاتورة…"}
              </p>
            )}
            {error && (
              <p role="alert" className="mt-3 rounded-xl bg-danger-50 p-3 text-sm text-danger-900">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="mt-3 rounded-xl bg-success-50 p-3 text-sm text-success-900">
                {notice}
              </p>
            )}
            {review && (
              <div className="mt-4 space-y-4">
                <dl className="grid gap-3 rounded-xl bg-navy-50 p-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-slate-600">الفاتورة</dt>
                    <dd className="mt-1 break-words font-bold text-navy-900">
                      <bdi>{review.invoiceNumber}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">الصافي بعد الخصم</dt>
                    <dd className="mt-1 font-bold text-navy-900">
                      {formatMoney(review.netMinor, review.currency)} · <bdi>{review.currency}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">الحالة</dt>
                    <dd className="mt-1 font-semibold">
                      {{ open: "مفتوحة", paid: "مدفوعة", cancelled: "ملغاة" }[review.status]}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-slate-600">الفترة المحاسبية</dt>
                    <dd className="mt-1 font-semibold">{review.periodLocked ? "مقفلة" : "مفتوحة"}</dd>
                  </div>
                </dl>
                <section aria-label="ارتباطات الفاتورة">
                  <h3 className="text-sm font-bold text-navy-900">ارتباطات الفاتورة</h3>
                  <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                    {kinds.map((kind) => (
                      <div
                        key={kind}
                        className="flex justify-between gap-2 border-b border-slate-100 py-1 text-xs"
                      >
                        <dt className="text-slate-700">{linkLabels[kind]}</dt>
                        <dd className={review.links[kind] ? "font-bold text-warning-900" : "text-slate-600"}>
                          {review.links[kind] ? "مرتبط" : "لا يوجد"}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
                {review.guidance && (
                  <p className="rounded-xl bg-warning-50 p-3 text-sm leading-6 text-warning-900">
                    {review.guidance}
                  </p>
                )}
                {!notice && !isCancellable(review) && !review.guidance && (
                  <p className="rounded-xl bg-warning-50 p-3 text-sm text-warning-900">
                    الإلغاء غير متاح لهذه الفاتورة. راجع حالتها وارتباطاتها مع المسؤول المالي.
                  </p>
                )}
                {isCancellable(review) && !uncertain && (
                  <>
                    <p className="text-sm leading-6 text-slate-700">
                      سيُلغى صافي الفاتورة البالغ {formatMoney(review.netMinor, review.currency)} (
                      {CURRENCY_LABEL[review.currency]}) من حساب المريض. يُحفظ السبب في سجل التدقيق.
                    </p>
                    <label htmlFor={uid + "-reason"} className="block text-sm font-bold text-navy-900">
                      سبب الإلغاء
                    </label>
                    <textarea
                      id={uid + "-reason"}
                      maxLength={300}
                      minLength={3}
                      required
                      rows={2}
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      disabled={busy}
                      aria-describedby={uid + "-hint"}
                      className="block w-full rounded-xl border border-slate-300 p-2 text-sm"
                    />
                    <p id={uid + "-hint"} className="text-xs text-slate-600">
                      اكتب سببًا من ٣ إلى ٣٠٠ حرف.
                    </p>
                  </>
                )}
              </div>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
              <ActionButton
                data-close-invoice
                type="button"
                tone="quiet"
                className="min-h-11"
                onClick={close}
                disabled={busy}
              >
                إغلاق
              </ActionButton>
              {(!review || uncertain) && !busy && (
                <ActionButton
                  type="button"
                  className="min-h-11"
                  onClick={() => void load(selected, uncertain)}
                >
                  التحقق من حالة الفاتورة
                </ActionButton>
              )}
              {review && isCancellable(review) && !uncertain && (
                <button
                  type="button"
                  disabled={disabled || busy || reason.trim().length < 3}
                  onClick={() => void cancel()}
                  className="min-h-11 rounded-xl bg-danger-700 px-4 text-sm font-bold text-white disabled:opacity-50"
                >
                  تأكيد إلغاء الفاتورة
                </button>
              )}
            </div>
          </section>
        </Modal>
      )}
    </>
  );
}
