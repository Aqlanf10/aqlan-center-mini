"use client";

import { useEffect, useState } from "react";
import {
  APPLIANCE_LABEL, ARCHES_LABEL, PHASE_LABEL, PHASE_ORDER, SLOT_LABEL,
  usesArchwires, wiresFor,
  type Appliance, type Arches, type OrthoPhase, type SlotSize,
} from "@/lib/ortho";
import {
  LEGACY_FINANCIAL_HINT, LEGACY_FINANCIAL_LABEL, LEGACY_FINANCIAL_MODES, monthsBefore,
  type LegacyFinancialMode,
} from "@/lib/ortho-baseline";
import { friendlyDateLong } from "@/lib/reminders";
import {
  ORTHO_PARENT_READ_TIMEOUT_MS, verifiedInvoiceOrthoArches,
  type NewCaseProps, type OrthoCase,
} from "./patientOrthoHelpers";
import { UncertainWrite, useOrthoDraft } from "./patientOrthoLifecycle";

/* ═══════════════ نماذج فتح الحالة والحالة السابقة ═══════════════ */

export function NewCaseIntake({ assessmentId, assessmentChanged, ...props }: NewCaseProps & {
  assessmentId: number | null; assessmentChanged: boolean;
}) {
  const { patientId } = props;
  const [attempt, retry] = useState(0);
  const [read, setRead] = useState<{ id: number; attempt: number; arches: Arches | null } | null>(null);
  useEffect(() => {
    if (assessmentId === null || assessmentChanged) return;
    const controller = new AbortController();
    let current = true;
    const timer = setTimeout(() => {
      controller.abort();
      if (current) setRead({ id: assessmentId, attempt, arches: null });
    }, ORTHO_PARENT_READ_TIMEOUT_MS);
    void (async () => {
      try {
        const response = await fetch(`/api/patients/${patientId}/cases`, { cache: "no-store", signal: controller.signal });
        const payload: unknown = response.ok ? await response.json() : null;
        if (current && !controller.signal.aborted) {
          setRead({ id: assessmentId, attempt, arches: verifiedInvoiceOrthoArches(payload, patientId, assessmentId) });
        }
      } catch {
        if (current && !controller.signal.aborted) setRead({ id: assessmentId, attempt, arches: null });
      } finally { clearTimeout(timer); }
    })();
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [patientId, assessmentId, assessmentChanged, attempt]);

  if (assessmentChanged) return <p role="alert">تغيّرت الحالة الأولية أو توجد أكثر من حالة. راجع الحالات ثم أعد فتح النموذج؛ لم يُختَر نطاق بديل.</p>;
  if (assessmentId === null) return <NewCase {...props} />;
  if (read?.id !== assessmentId || read.attempt !== attempt) return <p role="status">جارٍ التحقق من نطاق حالة التقويم الأولية…</p>;
  if (!read.arches) return <div>
    <p role="alert">تعذّر التحقق من نطاق حالة التقويم المرتبطة بالفاتورة. لم يُفترض أي فك.</p>
    <button type="button" onClick={() => retry((value) => value + 1)} className="min-h-11 rounded-lg border border-slate-300 px-3">إعادة التحقق</button>
  </div>;
  return <NewCase {...props} invoiceAssessment={{ id: assessmentId, arches: read.arches }} />;
}

export function NewCase({ patientId, today, onSaved, onError, invoiceAssessment }: NewCaseProps & {
  invoiceAssessment?: { id: number; arches: Arches };
}) {
  const form = useOrthoDraft("new", patientId);
  const [appliance, setAppliance] = form.field<Appliance>("appliance", "fixed_metal");
  const [arches, setArches] = form.field<Arches>("arches", invoiceAssessment?.arches ?? "both");
  const [slot, setSlot] = form.field<SlotSize>("slot", "022");
  const [bracketSystem, setBracketSystem] = form.field("bracketSystem", "MBT");
  const [startDate, setStartDate] = form.field("startDate", today);
  const [plannedMonths, setPlannedMonths] = form.field("plannedMonths", "18");
  const saving = form.draft.busy;
  const scopeMismatch = invoiceAssessment !== undefined && arches !== invoiceAssessment.arches;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || form.draft.uncertain || scopeMismatch) return;
    const operation = form.begin(!form.owner.cases.some((row) => row.status === "active" || row.status === "retention"));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/ortho", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, appliance, arches, slot, bracketSystem, startDate,
          ...(invoiceAssessment ? { expectedAssessmentCaseId: invoiceAssessment.id } : {}),
          plannedMonths: Number(plannedMonths) || 18,
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر الفتح."); return; }
      onSaved();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحفظ. راجع الحالة قبل تكرار الطلب."); }
    } finally {
      form.finish(operation);
    }
  };

  return (
    <form onSubmit={submit} className="rounded-2xl border border-navy-800 bg-white p-4 shadow-xs">
      <UncertainWrite draft={form.draft} />
      <h3 className="mb-3 text-sm font-black text-navy-900">فتح حالة تقويم جديدة</h3>
      {invoiceAssessment ? <p data-testid="ortho-invoice-arches" className="mb-2 text-xs text-slate-700">
        نطاق الحالة المرتبطة بالفاتورة: <strong>{ARCHES_LABEL[invoiceAssessment.arches]}</strong>. الربط لا يؤكد السداد أو الجاهزية السريرية.
      </p> : null}
      {scopeMismatch ? <p role="alert" className="mb-2 text-xs font-bold text-amber-900">النطاق المختار لا يطابق الحالة الأولية. راجع النطاق قبل الحفظ.</p> : null}
      <div className="mb-2 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">الجهاز</span>
          <select value={appliance} onChange={(event) => setAppliance(event.target.value as Appliance)}
            aria-label="نوع الجهاز"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(APPLIANCE_LABEL) as Appliance[]).map((value) => (
              <option key={value} value={value}>{APPLIANCE_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label className="min-w-[7rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">الفكّان</span>
          <select value={arches} onChange={(event) => setArches(event.target.value as Arches)}
            aria-label="الفكّان المعالَجان"
            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
            {(Object.keys(ARCHES_LABEL) as Arches[]).map((value) => (
              <option key={value} value={value}>{ARCHES_LABEL[value]}</option>
            ))}
          </select>
        </label>
      </div>

      {usesArchwires(appliance) ? (
        <div className="mb-2 flex flex-wrap gap-2">
          <label className="min-w-[7rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">الشقّ</span>
            <select value={slot} onChange={(event) => setSlot(event.target.value as SlotSize)}
              aria-label="مقاس الشقّ"
              className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs">
              {(Object.keys(SLOT_LABEL) as SlotSize[]).map((value) => (
                <option key={value} value={value}>{SLOT_LABEL[value]}</option>
              ))}
            </select>
          </label>
          <label className="min-w-[8rem] flex-1">
            <span className="mb-1 block text-[10px] font-bold text-slate-500">نظام البراكيت</span>
            <input value={bracketSystem} onChange={(event) => setBracketSystem(event.target.value)}
              aria-label="نظام البراكيت" dir="ltr"
              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-mono" />
          </label>
        </div>
      ) : null}

      <div className="mb-3 flex flex-wrap gap-2">
        <label className="min-w-[9rem] flex-1">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">تاريخ البدء</span>
          <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)}
            aria-label="تاريخ بدء التقويم"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
        <label className="w-32">
          <span className="mb-1 block text-[10px] font-bold text-slate-500">المدة (أشهر)</span>
          <input value={plannedMonths} onChange={(event) => setPlannedMonths(event.target.value)}
            aria-label="المدة المتوقعة" inputMode="numeric" dir="ltr"
            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs" />
        </label>
      </div>

      <button type="submit" disabled={saving || form.draft.uncertain || scopeMismatch}
        className="w-full rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white disabled:opacity-50">
        افتح الحالة
      </button>
    </form>
  );
}

/* ═══════════════ (CASE-1) الحالة السابقة (قبل النظام) ═══════════════ */

export function LegacyBaselineSummary({ row }: { row: OrthoCase }) {
  return (
    <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-950">
      <p className="font-extrabold">
        حالة سابقة سُجّلت
        {row.baselineRecordedAt ? ` في ${friendlyDateLong(row.baselineRecordedAt.slice(0, 10))}` : ""}
        {" "}— لا فواتير ولا زيارات قبلها في النظام.
      </p>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {row.responsibleDoctorName ? <span>الطبيب المسؤول: <b>{row.responsibleDoctorName}</b></span> : null}
        {row.elastics ? <span>المطاطات: <b>{row.elastics}</b></span> : null}
        {row.legacyFinancialMode ? (
          <span>المال قبل النظام: <b>{LEGACY_FINANCIAL_LABEL[row.legacyFinancialMode]}</b></span>
        ) : null}
      </div>
      {row.legacyFinancialMode ? (
        <p className="mt-1 text-amber-800">{LEGACY_FINANCIAL_HINT[row.legacyFinancialMode]}</p>
      ) : null}
      {row.remainingObjectives ? (
        <p className="mt-1 whitespace-pre-line"><b>الأهداف المتبقية:</b> {row.remainingObjectives}</p>
      ) : null}
    </div>
  );
}

export function CaseResponsibleDoctor({ name, canAssign, disabled, onAssign }: {
  name: string | null; canAssign: boolean; disabled: boolean; onAssign: (doctorId: number) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [doctors, setDoctors] = useState<{ id: number; name: string }[] | null>(null);
  const [selected, select] = useState("");
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!open || !canAssign) return;
    const controller = new AbortController();
    void fetch("/api/parties?kind=doctor", { cache: "no-store", signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error("Unavailable");
      const payload = await response.json();
      const rows: unknown = Array.isArray(payload) ? payload : payload.balances;
      if (!Array.isArray(rows)) throw new Error("Unavailable");
      if (!controller.signal.aborted) setDoctors(rows.filter(row =>
        typeof row?.id === "number" && row.id > 0 && typeof row?.name === "string" &&
        row.name.trim() && row.isActive !== false,
      ));
    }).catch(() => { if (!controller.signal.aborted) fail(true); });
    return () => controller.abort();
  }, [open, canAssign]);
  const close = () => { setOpen(false); setDoctors(null); select(""); fail(false); };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-700">
      <span>الطبيب المسؤول: <strong>{name || "غير معيّن"}</strong></span>
      {canAssign && !open ? <button type="button" disabled={disabled} onClick={() => setOpen(true)}
        className="min-h-11 rounded-lg border border-navy-200 bg-white px-3 font-bold text-navy-900 disabled:opacity-50">
        {name ? "تغيير الطبيب المسؤول" : "تعيين الطبيب المسؤول"}
      </button> : null}
      {canAssign && open ? <form className="flex flex-wrap items-center gap-2" onSubmit={async (event) => {
        event.preventDefault();
        const doctorId = Number(selected);
        if (!disabled && doctors?.some(doctor => doctor.id === doctorId) && await onAssign(doctorId)) close();
      }}>
        {failed ? <span role="alert">تعذّر تحميل قائمة الأطباء. أغلقها وحاول مجددًا.</span> : null}
        <select aria-label="اختيار الطبيب المسؤول" value={selected} onChange={(event) => select(event.target.value)}
          disabled={disabled || !doctors?.length} className="min-h-11 max-w-full rounded-lg border bg-white px-2">
          <option value="">{doctors === null ? "جارٍ تحميل الأطباء…" : doctors.length ? "اختر طبيبًا" : "لا أطباء متاحون"}</option>
          {doctors?.map(doctor => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
        </select>
        <button type="submit" disabled={disabled || !selected} className="min-h-11 rounded-lg bg-navy-900 px-3 font-bold text-white disabled:opacity-50">حفظ الطبيب</button>
        <button type="button" disabled={disabled} onClick={close} className="min-h-11 rounded-lg border px-3">إلغاء</button>
      </form> : null}
    </div>
  );
}

export function LegacyBaselineForm({ patientId, today, onSaved, onError }: {
  patientId: number; today: string; onSaved: () => void; onError: (message: string | null) => void;
}) {
  const form = useOrthoDraft("baseline", patientId);
  const [appliance, setAppliance] = form.field<Appliance>("appliance", "fixed_metal");
  const [arches, setArches] = form.field<Arches>("arches", "both");
  const [slot, setSlot] = form.field<SlotSize>("slot", "022");
  const [phase, setPhase] = form.field<OrthoPhase>("phase", "working");
  const [upperWire, setUpperWire] = form.field("upperWire", "");
  const [lowerWire, setLowerWire] = form.field("lowerWire", "");
  const [elastics, setElastics] = form.field("elastics", "");
  const [monthsElapsed, setMonthsElapsed] = form.field("monthsElapsed", "6");
  const [monthsRemaining, setMonthsRemaining] = form.field("monthsRemaining", "12");
  const [financialMode, setFinancialMode] = form.field<LegacyFinancialMode | "">("financialMode", "");
  const [objectives, setObjectives] = form.field("objectives", "");
  const [doctorId, setDoctorId] = form.field("doctorId", "");
  const [doctors, setDoctors] = useState<{ id: number; name: string }[]>([]);
  const saving = form.draft.busy;

  useEffect(() => {
    let alive = true;
    void fetch("/api/parties?kind=doctor", { cache: "no-store" })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((payload) => {
        if (!alive || !payload) return;
        const list = Array.isArray(payload) ? payload : payload.balances ?? [];
        setDoctors(list.map((one: { id: number; name: string }) => ({ id: one.id, name: one.name })));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const elapsedNumber = Number(monthsElapsed);
  const derivedStart = Number.isInteger(elapsedNumber) && elapsedNumber >= 0 && elapsedNumber <= 120
    ? monthsBefore(today, elapsedNumber) : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || form.draft.uncertain) return;
    if (!financialMode) { onError("اختر كيف عومل المال قبل النظام."); return; }
    const operation = form.begin((form.session?.role === "admin" || form.session?.role === "doctor") && !form.owner.cases.some((row) => row.status === "active" || row.status === "retention"));
    if (!operation) return;
    onError(null);
    try {
      const response = await fetch("/api/ortho/baseline", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patientId, appliance, arches, slot, phase, upperWire, lowerWire, elastics,
          monthsElapsed: Number(monthsElapsed), monthsRemaining: Number(monthsRemaining),
          financialMode, remainingObjectives: objectives,
          responsibleDoctorId: doctorId ? Number(doctorId) : null,
        }),
      });
      if (!form.checkHeaders(response, operation)) return;
      const payload = await response.json().catch(() => null);
      if (!form.current(operation)) return;
      if (!response.ok) { if (response.status >= 500) form.uncertain(); onError(payload?.message ?? "تعذّر التسجيل."); return; }
      onSaved();
    } catch {
      if (form.current(operation)) { form.uncertain(); onError("تعذّر تأكيد نتيجة الحفظ. راجع الحالة قبل تكرار الطلب."); }
    } finally {
      form.finish(operation);
    }
  };

  const field = "w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs";
  const label = "mb-1 block text-[10px] font-bold text-slate-500";

  return (
    <form onSubmit={submit} className="rounded-2xl border border-amber-300 bg-white p-4 shadow-xs">
      <UncertainWrite draft={form.draft} />
      <h3 className="text-sm font-black text-navy-900">تسجيل حالة سابقة (قبل النظام)</h3>
      <p className="mb-3 text-[11px] text-slate-500">
        لقطةٌ لحال العلاج اليوم — لا تُنشأ فواتير ولا زيارات عن الماضي.
      </p>

      <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label>
          <span className={label}>الجهاز</span>
          <select value={appliance} onChange={(event) => setAppliance(event.target.value as Appliance)}
            aria-label="نوع الجهاز" className={field}>
            {(Object.keys(APPLIANCE_LABEL) as Appliance[]).map((value) => (
              <option key={value} value={value}>{APPLIANCE_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>الفكّان</span>
          <select value={arches} onChange={(event) => setArches(event.target.value as Arches)}
            aria-label="الفكّان المعالَجان" className={field}>
            {(Object.keys(ARCHES_LABEL) as Arches[]).map((value) => (
              <option key={value} value={value}>{ARCHES_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>الشقّ</span>
          <select value={slot} onChange={(event) => setSlot(event.target.value as SlotSize)}
            aria-label="مقاس الشقّ" className={field}>
            {(Object.keys(SLOT_LABEL) as SlotSize[]).map((value) => (
              <option key={value} value={value}>{SLOT_LABEL[value]}</option>
            ))}
          </select>
        </label>
        <label>
          <span className={label}>المرحلة الحالية</span>
          <select value={phase} onChange={(event) => setPhase(event.target.value as OrthoPhase)}
            aria-label="المرحلة الحالية" className={field}>
            {PHASE_ORDER.map((value) => <option key={value} value={value}>{PHASE_LABEL[value]}</option>)}
          </select>
        </label>
      </div>

      <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label>
          <span className={label}>السلك العلوي الحالي</span>
          <input value={upperWire} onChange={(event) => setUpperWire(event.target.value)} list="legacy-wires"
            aria-label="السلك العلوي الحالي" dir="ltr" className={`${field} font-mono`} />
        </label>
        <label>
          <span className={label}>السلك السفلي الحالي</span>
          <input value={lowerWire} onChange={(event) => setLowerWire(event.target.value)} list="legacy-wires"
            aria-label="السلك السفلي الحالي" dir="ltr" className={`${field} font-mono`} />
        </label>
        <label>
          <span className={label}>منذ كم شهرًا بدأ</span>
          <input value={monthsElapsed} onChange={(event) => setMonthsElapsed(event.target.value)}
            aria-label="الأشهر المنقضية" inputMode="numeric" dir="ltr" className={field} />
        </label>
        <label>
          <span className={label}>الأشهر المتبقية</span>
          <input value={monthsRemaining} onChange={(event) => setMonthsRemaining(event.target.value)}
            aria-label="الأشهر المتبقية" inputMode="numeric" dir="ltr" className={field} />
        </label>
      </div>
      <datalist id="legacy-wires">
        {wiresFor(slot).map((wire) => <option key={wire.code} value={wire.code} />)}
      </datalist>
      {derivedStart ? (
        <p className="mb-2 text-[11px] text-slate-500">بدء تقريبي: {friendlyDateLong(derivedStart)}</p>
      ) : null}

      <div className="mb-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label>
          <span className={label}>المطاطات الحالية</span>
          <input value={elastics} onChange={(event) => setElastics(event.target.value)}
            aria-label="المطاطات الحالية" placeholder="صنف ثانٍ 3/16 — ليلًا" className={field} />
        </label>
        <label>
          <span className={label}>الطبيب المسؤول</span>
          <select value={doctorId} onChange={(event) => setDoctorId(event.target.value)}
            aria-label="الطبيب المسؤول" className={field}>
            <option value="">— الطبيب الذي يسجّل —</option>
            {doctors.map((doctor) => <option key={doctor.id} value={doctor.id}>{doctor.name}</option>)}
          </select>
        </label>
      </div>

      <label className="mb-2 block">
        <span className={label}>كيف عومل المال قبل النظام</span>
        <select value={financialMode} onChange={(event) => setFinancialMode(event.target.value as LegacyFinancialMode | "")}
          aria-label="النظام المالي السابق" className={field}>
          <option value="">— اختر —</option>
          {LEGACY_FINANCIAL_MODES.map((mode) => <option key={mode} value={mode}>{LEGACY_FINANCIAL_LABEL[mode]}</option>)}
        </select>
      </label>
      {financialMode ? (
        <p className="mb-2 rounded-lg bg-sky-50 px-2 py-1 text-[11px] text-sky-900">{LEGACY_FINANCIAL_HINT[financialMode]}</p>
      ) : null}

      <label className="mb-3 block">
        <span className={label}>الأهداف المتبقية</span>
        <textarea value={objectives} onChange={(event) => setObjectives(event.target.value)} rows={2}
          aria-label="الأهداف المتبقية" placeholder="إغلاق فراغ القلع العلوي، تصحيح الخط المتوسط…" className={field} />
      </label>

      <button type="submit" disabled={saving || form.draft.uncertain}
        className="w-full rounded-xl bg-navy-800 py-2.5 text-xs font-black text-white disabled:opacity-50">
        {saving ? "جارٍ التسجيل…" : "سجّل الحالة السابقة"}
      </button>
    </form>
  );
}
