"use client";

import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { isClinicalSignResult } from "@/lib/clinical-sign-result";
import { nextAdjustmentDate } from "@/lib/ortho";
import { ORTHO_RETURN_REVIEW_CODE, ORTHO_RETURN_REVIEW_MESSAGE } from "@/lib/ortho-adjustment-booking-contract";
import {
  friendlyDateLong, friendlyTime, orthoSessionBookedText, toWhatsAppNumber,
} from "@/lib/reminders";
import { useSession } from "../SessionProvider";
import { makeViewLease } from "./patientOrthoHelpers";
import { UncertainWrite, useOrthoDraft } from "./patientOrthoLifecycle";

/* ═══════════════ الجلسة القادمة المقترحة — إغلاق الحلقة ═══════════════ */

/**
 * (VISIT-FLOW-1) الشدّة سُجّلت في زيارة اليوم — والزيارة تُغلق عند الطبيب لا عند الاستقبال.
 *
 * التوقيع من هنا يكتفي بالشدّة المسجّلة (لا إجراء مسعَّر يُطلب)، ويُنهي الجلوس ويحرّر الكرسي،
 * فيصل المريض إلى الاستقبال وزيارته موقّعة: تراها «ماذا أُنجز اليوم» وتحصّل أو تؤجّل فقط.
 * من أراد إضافة إجراءٍ أو تشخيص يفتح «زيارة اليوم» ويوقّع من هناك.
 */
export function SignTodayVisitCard({ visitId, patientId, onError, onUncertain, onSigned }: { visitId: number; patientId: number; onError: (message: string | null) => void; onUncertain: () => void; onSigned?: () => void }) {
  const form = useOrthoDraft(`sign:${visitId}`);
  const session = useSession();
  const canSign = session?.role === "doctor" || session?.role === "admin";
  const busy = form.draft.busy;
  const [signed] = form.field("signed", false);

  const sign = async () => {
    const operation = form.begin(canSign && form.draft.values.get("signed") !== true && (form.owner.standalone || form.owner.cases.some((row) => row.adjustments.some((entry) => entry.visitId === visitId && !entry.visitSigned))));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch(`/api/visits/${visitId}/clinical`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sign" }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر توقيع الزيارة."); return; }
      if (!isClinicalSignResult(payload, visitId, patientId)) {
        form.uncertain(); onUncertain();
        onError("تعذّر تأكيد نتيجة التوقيع. قد تكون الزيارة وُقّعت؛ أعد تحميل السجل قبل أي محاولة أخرى.");
        return;
      }
      form.commit("signed", true);
      onSigned?.();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد توقيع الزيارة. أعد قراءة السجل قبل المحاولة."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <div className="rounded-2xl border border-sky-300 bg-sky-50 p-3 text-xs text-sky-950 shadow-xs">
      <UncertainWrite draft={form.draft} />
      {signed ? (
        <p className="font-black">✓ وُقّعت زيارة اليوم وأُرسل المريض إلى الاستقبال.</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-bold">سُجّلت الشدّة في زيارة اليوم.</p>
          {canSign ? (
            <button type="button" onClick={() => void sign()} disabled={busy || form.draft.uncertain}
              className="rounded-xl bg-sky-700 px-3 py-2 text-xs font-black text-white hover:bg-sky-800 disabled:opacity-60">
              {busy ? "جارٍ التوقيع…" : "وقّع الزيارة وأرسله للاستقبال"}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function NextAppointmentCard({
  patientId, patientName, patientPhone, caseId, adjustmentId, doneOn, nextWeeks,
  photosUploaded, onDismiss, onError, draftKey, contactReady, clinicName, clinicPhone,
}: {
  patientId: number; patientName: string; patientPhone: string | null;
  caseId: number; adjustmentId: number; doneOn: string; nextWeeks: number; photosUploaded: number;
  draftKey: string; contactReady: boolean; clinicName: string; clinicPhone: string;
  onDismiss: () => void; onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft(draftKey, patientId, caseId);
  const suggested = nextAdjustmentDate(doneOn, nextWeeks);
  const [booking, setBooking] = form.field("booking", false);
  const [date, setDate] = form.field("date", suggested);
  const [time, setTime] = form.field("time", "16:00");
  const busy = form.draft.busy;
  const [booked] = form.field<{ date: string; time: string; doctorName: string } | null>("booked", null);
  // The card survives Back/success, but a captured form command must not.
  // Retained draft values alone cannot distinguish two separate form openings.
  const bookingView = useMemo(() => ({ booking, draft: form.draft, lease: makeViewLease() }), [booking, form.draft]).lease;
  useLayoutEffect(() => {
    if (booking) bookingView.activate(); else bookingView.retire();
    return () => { bookingView.retire(); };
  }, [bookingView, booking]);
  const currentBookingView = () => bookingView.active && form.draft.values.get("booking") === true
    && !form.draft.values.get("booked");

  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewState, setPreviewState] = useState<{
    owner: typeof bookingView; attempt: number; clinician: { id: number; name: string; fingerprint: string } | null;
  } | null>(null);
  const currentPreview = previewState?.owner === bookingView && previewState.attempt === previewAttempt ? previewState : null;
  const clinician = booking && contactReady ? currentPreview?.clinician ?? null : null;
  useEffect(() => {
    if (!booking || !contactReady || booked) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ patientId: String(patientId), adjustmentId: String(adjustmentId) });
    const writePreview = (next: NonNullable<typeof previewState>["clinician"]) => {
      if (!controller.signal.aborted && bookingView.active) setPreviewState({ owner: bookingView, attempt: previewAttempt, clinician: next });
    };
    void (async () => {
      try {
        const response = await fetch(`/api/ortho/${caseId}/return-booking?${query}`, { cache: "no-store", signal: controller.signal });
        const p = response.ok ? await response.json() : null;
        writePreview(p?.ok === true && p.patientId === patientId && p.caseId === caseId && p.adjustmentId === adjustmentId
          && Number.isSafeInteger(p.doctorId) && p.doctorId > 0 && typeof p.doctorName === "string" && p.doctorName.trim()
          && typeof p.fingerprint === "string" && /^[a-f0-9]{64}$/.test(p.fingerprint)
          ? { id: p.doctorId, name: p.doctorName, fingerprint: p.fingerprint } : null);
      } catch {
        writePreview(null);
      }
    })();
    return () => controller.abort();
  }, [booking, contactReady, booked, bookingView, previewAttempt, caseId, adjustmentId, patientId]);

  const message = booked
    ? orthoSessionBookedText({
        patientName: patientName || "المريض",
        whenText: `${friendlyDateLong(booked.date)} الساعة ${friendlyTime(booked.time)}`,
        clinic: { name: clinicName, phone: clinicPhone || "04-253028" },
      })
    : null;
  const waLink = contactReady && booked && patientPhone
    ? (() => {
        const number = toWhatsAppNumber(patientPhone);
        return number
          ? `https://wa.me/${number}?text=${encodeURIComponent(message ?? "")}`
          : null;
      })()
    : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!clinician) return;
    const operation = form.begin(currentBookingView() && contactReady && form.owner.contact);
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/appointments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, date, time, durationMinutes: 15,
          appointmentType: "follow_up",
          orthoReturn: { caseId, adjustmentId, fingerprint: clinician.fingerprint },
          note: "جلسة شدّ تقويم — من كابينة التقويم",
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) {
        if (response.status >= 500) form.uncertain();
        if (payload?.code === ORTHO_RETURN_REVIEW_CODE) setPreviewAttempt((n) => n + 1);
        onError(payload?.suggestionMessage || payload?.message || "تعذّر الحجز.");
        return;
      }
      if (!Number.isSafeInteger(payload?.id) || payload.id <= 0 || payload.patientId !== patientId
        || payload.doctorId !== clinician.id || payload.scheduledDate !== date || payload.scheduledTime !== time
        || typeof payload.doctorName !== "string" || !payload.doctorName.trim()) {
        form.uncertain();
        onError("تعذّر التحقق من الموعد المحفوظ. راجع المواعيد قبل تكرار الحجز.");
        return;
      }
      form.commit("booked", { date: payload.scheduledDate, time: payload.scheduledTime, doctorName: payload.doctorName });
      bookingView.retire();
      form.commit("booking", false);
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحجز. راجع المواعيد قبل تكراره."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <div className="rounded-2xl border-2 border-emerald-500 bg-emerald-50 p-4 shadow-xs">
      <p className="mb-1 text-sm font-black text-emerald-900">
        {booked ? "تم حجز الجلسة القادمة بنجاح" : "📅 الجلسة القادمة المقترحة"}
      </p>
      <UncertainWrite draft={form.draft} />
      {!contactReady ? <p role="status">الحجز والتذكير متوقفان حتى التحقق من بيانات المريض.</p> : null}
      {photosUploaded > 0 ? (
        <p className="mb-1 text-xs font-bold text-emerald-700">
          📷 رُفعت {photosUploaded} صورة للجلسة وحُفظت مباشرة في ألبوم الحالة.
        </p>
      ) : null}
      <p className="mb-2 text-xs text-emerald-800">
        {friendlyDateLong(booked?.date ?? suggested)} — متابعة تقويم وشد · 15 دقيقة
        {booked ? ` · الساعة ${friendlyTime(booked.time)}` : ""}
      </p>
      {booked?.doctorName ? <p className="mb-2 text-xs text-emerald-900">الموعد مع: {booked.doctorName}</p> : null}

      {booked ? (
        <>
          {contactReady && waLink && message ? (
            <div className="flex flex-wrap gap-2">
              <a href={waLink} target="_blank" rel="noopener"
                className="flex-1 rounded-xl bg-emerald-600 py-2 text-center text-xs font-black text-white hover:bg-emerald-700 transition-colors">
                أرسل تأكيد الموعد واتساب
              </a>
              <button type="button"
                onClick={() => { if (form.editable() && form.owner.contact) void navigator.clipboard?.writeText(message).catch(() => {}); }}
                className="rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
                انسخ الرسالة
              </button>
            </div>
          ) : null}
          <button onClick={() => { if (form.editable()) onDismiss(); }}
            className="mt-2 w-full rounded-xl border border-emerald-300 bg-white py-2 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
            تم — إغلاق
          </button>
        </>
      ) : !booking ? (
        <div className="flex flex-wrap gap-2">
          <button disabled={!contactReady || busy || form.draft.uncertain} onClick={() => {
            if (form.editable() && !form.draft.values.get("booking") && !form.draft.values.get("booked")) setBooking(true);
          }}
            className="flex-1 rounded-xl bg-emerald-600 py-2.5 text-xs font-black text-white hover:bg-emerald-700 transition-colors">
            📅 حجز الموعد المقترح الآن
          </button>
          <button onClick={() => { if (form.editable()) onDismiss(); }}
            className="rounded-xl border border-emerald-300 bg-white px-4 py-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-50">
            لاحقًا
          </button>
        </div>
      ) : (
        <form onSubmit={submit} className="rounded-xl border border-emerald-200 bg-white p-3">
          {clinician ? <p className="mb-2 text-xs font-bold">الطبيب المسؤول: {clinician.name}</p>
            : currentPreview ? <div role="status" className="mb-2 text-xs">
              {ORTHO_RETURN_REVIEW_MESSAGE}
              {" "}<button type="button" className="underline" onClick={() => setPreviewAttempt((n) => n + 1)}>أعد التحقق من الطبيب</button>
            </div> : <p role="status" className="mb-2 text-xs">جارٍ التحقق من الطبيب المسؤول…</p>}
          <div className="mb-2 flex flex-wrap gap-2">
            <label className="min-w-[9rem] flex-1">
              <span className="mb-1 block text-[10px] font-bold text-slate-500">التاريخ المقترح</span>
              <input type="date" value={date} onChange={(event) => { if (currentBookingView()) setDate(event.target.value); }}
                aria-label="تاريخ الجلسة القادمة"
                className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
            </label>
            <label className="w-32">
              <span className="mb-1 block text-[10px] font-bold text-slate-500">الوقت</span>
              <input type="time" value={time} onChange={(event) => { if (currentBookingView()) setTime(event.target.value); }}
                aria-label="وقت الجلسة القادمة"
                className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy || form.draft.uncertain || !contactReady || !clinician || !date || !time}
              className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-black text-white disabled:opacity-50">
              {busy ? "جارٍ الحجز…" : "أكّد الحجز"}
            </button>
            <button type="button" onClick={() => {
              if (!form.editable() || !currentBookingView()) return;
              bookingView.retire(); setBooking(false);
            }}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-600">
              رجوع
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
