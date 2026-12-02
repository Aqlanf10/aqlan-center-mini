"use client";

import { LabOrderCostForm } from "@/components/LabOrderCostForm";
import { LAB_STATUS_LABEL } from "@/lib/lab";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useRef, useState } from "react";
import { PageHeader, ActionButton } from "@/components/PageHeader";
import { useSession } from "@/components/SessionProvider";
import { labOperationsRole, labOrderGrants, labPrintGrant, legacyLabOrderCost } from "@/lib/staff-access-lab";
import { staffActionVisible } from "@/lib/staff-access-types";

const options = [
  { operation: "create", grant: labOrderGrants.create, label: "إنشاء طلب غير مرسل" },
  { operation: "status", grant: labOrderGrants.track, label: "تحديث حالة الطلب" },
  { operation: "date", grant: labOrderGrants.track, label: "تعديل موعد التسليم" },
  { operation: "cancel-pending", grant: labOrderGrants.pending, label: "إلغاء طلب غير مرسل" },
  { operation: "cancel-dispatched", grant: labOrderGrants.dispatched, label: "إلغاء إرسالية قائمة" },
] as const;
const states = LAB_STATUS_LABEL;
const control =
  "mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-navy-900";
export function LabOperationalDesk() {
  const session = useSession();
  const available = options.filter((option) =>
    staffActionVisible(
      session,
      option.grant,
      option.grant === labOrderGrants.dispatched
        ? session?.role === "admin"
        : labOperationsRole(session?.role),
    ),
  );
  const [choice, setChoice] = useState<string>("");
  const selected = available.find((option) => option.operation === choice) ?? available[0];
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [needsReview, setNeedsReview] = useState(false);
  const lock = useRef(false);
  const createKey = useRef<string | null>(null);
  const canPrint = staffActionVisible(session, labPrintGrant, session?.role === "admin" || session?.role === "doctor");
  const printControl = canPrint && <LabDispatchPrintForm />;
  const canViewCost = staffActionVisible(session, labOrderGrants.cost, legacyLabOrderCost(session?.role, session?.permissions));
  const costControl = canViewCost && <LabOrderCostForm />;
  if (!selected)
    return (
      <main dir="rtl" className="p-4">
        <PageHeader title="متابعة أوامر المختبر" />
        {printControl}
        {costControl}
        {!canViewCost && !canPrint && <p>لا توجد إجراءات مختبر متاحة لهذا الحساب.</p>}
      </main>
    );
  const operation = selected.operation;
  const create = operation === "create",
    cancel = operation.startsWith("cancel");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || needsReview) return;
    const form = new FormData(event.currentTarget);
    const id = Number(form.get("orderId"));
    const body: Record<string, unknown> = create
      ? {
          patientId: Number(form.get("patientId")),
          visitId: Number(form.get("visitId")),
          workType: String(form.get("work")).trim(),
        }
      : { operation };
    if (!create && form.get("expectedStatus")) body.expectedStatus = form.get("expectedStatus");
    if (operation === "date") body.dueDate = form.get("date");
    if (operation === "status") body.status = form.get("status");
    if (form.has("note")) body.note = String(form.get("note")).trim();
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(create ? "/api/lab?view=operations" : `/api/lab/${id}?view=operations`, {
        method: create ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json", ...(create && { "Idempotency-Key": createKey.current ??= newIdempotencyKey("lab") }) },
        cache: "no-store",
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok && response.status < 500) {
        if (create && ["lab_request_key_reused","lab_request_key_used"].includes(data?.code)) setNeedsReview(true);
        setError(typeof data?.message === "string" ? data.message : "رُفض الإجراء. راجع بيانات الطلب.");
        return;
      }
      if (
        !response.ok ||
        !Number.isSafeInteger(data?.id) ||
        data.id <= 0 ||
        (!create && data.id !== id) ||
        typeof data.dueDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.dueDate) ||
        !Object.hasOwn(states, data.status) ||
        (cancel && data.status !== "cancelled") ||
        (body.status && data.status !== body.status) ||
        (body.dueDate && data.dueDate !== body.dueDate)
      )
        throw new Error();
      if (create) createKey.current = null;
      setMessage(
        `حُفظ طلب المختبر رقم ${data.id} · ${states[data.status as keyof typeof states]} · موعد التسليم ${data.dueDate}.`,
      );
      setNeedsReview(true);
    } catch {
      setError(create ? "تعذّر التحقق من الحفظ. أعد إرسال الطلب نفسه للتحقق منه." : "تعذّر التحقق من النتيجة. راجع سجل الطلب قبل إرسال أي تعديل آخر.");
      setNeedsReview(!create);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <main dir="rtl" className="mx-auto max-w-2xl p-4">
      <PageHeader title="متابعة أوامر المختبر" subtitle="متابعة طلب محدد ضمن نطاق المرضى المسموح لك." />
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
        <label className="block text-sm font-bold">
          الإجراء
          <select
            disabled={busy}
            value={selected.operation}
            className={control}
            onChange={(e) => {
              setChoice(e.target.value);
              setMessage("");
              setError("");
              setNeedsReview(false);
            }}
          >
            {available.map((item) => (
              <option key={item.operation} value={item.operation}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <form key={selected.operation} onSubmit={submit}>
          <fieldset disabled={busy || needsReview} className="space-y-3 text-sm font-semibold">
            {create ? (
              <>
                <label className="block">
                  معرّف المريض
                  <input
                    name="patientId"
                    type="number"
                    min="1"
                    max="2147483647"
                    required
                    className={control}
                  />
                </label>
                <label className="block">
                  رقم الزيارة
                  <input name="visitId" type="number" min="1" max="2147483647" required className={control} />
                </label>
                <label className="block">
                  نوع العمل
                  <input name="work" required maxLength={80} className={control} />
                </label>
              </>
            ) : (
              <label className="block">
                رقم طلب المختبر
                <input name="orderId" type="number" min="1" max="2147483647" required className={control} />
              </label>
            )}
            {selected.operation !== "create" && <label className="grid gap-1">الحالة الحالية للعمل
              <select name="expectedStatus" className={control} required defaultValue={selected.operation === "cancel-pending" ? "needed" : ""}>
                <option value="">اختر الحالة الحالية</option>{Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>}
            {selected.operation === "date" && (
              <label className="block">
                موعد التسليم
                <input name="date" type="date" required className={control} />
              </label>
            )}
            {selected.operation === "status" && (
              <label className="block">
                الحالة الجديدة
                <select name="status" required defaultValue="" className={control}>
                  <option value="">اختر الحالة</option>
                  {(["sent", "in_progress", "received", "delivered", "remake"] as const).map((key) => (
                    <option key={key} value={key}>
                      {states[key]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selected.operation !== "date" && (
              <label className="block">
                {cancel ? "سبب الإلغاء" : "ملاحظة المتابعة (اختيارية)"}
                <textarea name="note" required={cancel} maxLength={300} rows={2} className={control} />
              </label>
            )}
            <ActionButton type="submit" tone={cancel ? "danger" : "primary"} className="min-h-11">
              {busy ? "جارٍ الحفظ…" : cancel ? "تأكيد إلغاء طلب المختبر" : "حفظ طلب المختبر"}
            </ActionButton>
          </fieldset>
        </form>
        {error && (
          <p role="alert" className="rounded-lg bg-danger-50 p-3 text-sm text-danger-900">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="rounded-lg bg-success-50 p-3 text-sm text-success-900">
            {message}
          </p>
        )}
        {needsReview && (
          <ActionButton
            type="button"
            tone="quiet"
            onClick={() => {
              createKey.current = null;
              setNeedsReview(false);
              setMessage("");
              setError("");
            }}
          >
            بدء إجراء آخر
          </ActionButton>
        )}
      </section>
      {printControl}
      {costControl}
    </main>
  );
}

function LabDispatchPrintForm() {
  const [number, setNumber] = useState("");
  const id = Number(number);
  const valid = /^[1-9]\d*$/.test(number) && id <= 2147483647;
  return <section className="mt-4 rounded-xl border bg-white p-4">
    <label className="block font-bold">رقم إرسالية المختبر
      <input inputMode="numeric" className={control} value={number}
        onChange={event => setNumber(event.target.value.trim())} />
    </label>
    {valid && <a className="mt-3 inline-block font-bold underline" href={`/print/lab/${id}`}
      target="_blank" rel="noreferrer">طباعة إرسالية المختبر</a>}
  </section>;
}
