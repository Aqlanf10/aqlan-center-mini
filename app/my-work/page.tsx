"use client";

import { useEffect, useState } from "react";
import { DoctorDailyScheduleCard } from "@/components/DoctorDailyScheduleCard";
import { PageHeader } from "@/components/PageHeader";
import { useSessionActions } from "@/components/SessionProvider";
import {
  MISSED_APPOINTMENT_LABEL, REFERRAL_SPECIALTY_LABEL, REFERRAL_URGENCY_LABEL, WORKFLOW_STATE_LABEL,
  type Referral,
} from "@/lib/referrals";

/**
 * (REF-2) «عملي السريري» — docs/INTERNAL_REFERRAL_WORKFLOW.md §8.
 *
 * قائمةٌ واحدة للطبيب من بياناتٍ قائمة: ما أُحيل إليّ، ومرضاي اليوم مع سياق الإحالة، وما أحلتُه
 * ولم يعد، وما عاد إليّ ولم أطّلع عليه. كل سطرٍ يفتح ملف المريض — والخطوات نفسها هناك.
 */

type Row = Referral & { patientName: string };
interface Feed { toMe: Row[]; sentOpen: Row[]; returnedToMe: Row[] }

function ageDays(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
}

function ReferralLine({ row, side }: { row: Row; side: "to" | "from" }) {
  const state = row.workflowState ? WORKFLOW_STATE_LABEL[row.workflowState] : "";
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={`/patients/${row.patientId}?tab=treatment`} className="text-sm font-extrabold text-navy-900 hover:underline">
          {row.patientName}
        </a>
        <span className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-700">{state}</span>
      </div>
      <p className="mt-1 text-xs text-slate-700">
        {REFERRAL_SPECIALTY_LABEL[row.toSpecialty]}
        {row.teeth ? <> · الأسنان <span dir="ltr">{row.teeth}</span></> : null}
        {row.urgency !== "routine" ? ` · ${REFERRAL_URGENCY_LABEL[row.urgency]}` : ""}
        {side === "to" ? (row.doctorName ? ` · من ${row.doctorName}` : "") : ` · إلى ${row.toName}`}
        {` · منذ ${ageDays(row.createdAt)} يوم`}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{row.reason}</p>
      {row.appointmentDate ? <p className="mt-1 text-[11px] font-bold text-slate-600">📅 {row.appointmentDate}</p> : null}
      {row.missedAppointment ? (
        <p className="mt-1 text-[11px] font-bold text-amber-700">⚠️ {MISSED_APPOINTMENT_LABEL[row.missedAppointment]} — بانتظار إعادة الحجز</p>
      ) : null}
      {row.procedurePerformed ? <p className="mt-1 text-xs font-bold text-emerald-800">ما أُنجز: {row.procedurePerformed}</p> : null}
      {row.outcomeNote ? <p className="mt-1 text-xs text-slate-600">ملاحظة: {row.outcomeNote}</p> : null}
    </li>
  );
}

function Section({ title, empty, children, count }: { title: string; empty: string; children: React.ReactNode; count: number }) {
  return (
    <section className="mb-5" aria-label={title}>
      <h2 className="mb-2 text-sm font-extrabold text-navy-900">{title} <span className="text-slate-400">({count})</span></h2>
      {count === 0 ? <p className="text-xs text-slate-500">{empty}</p> : <ul className="space-y-2">{children}</ul>}
    </section>
  );
}

export default function MyWorkPage() {
  const { session, ready } = useSessionActions();
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unlinkedAdmin =
    ready &&
    session?.role === "admin" &&
    !(typeof session.doctorPartyId === "number" && session.doctorPartyId > 0);
  const canLoadClinicalWork = ready && Boolean(session) && !unlinkedAdmin;

  useEffect(() => {
    if (!canLoadClinicalWork) return;
    const controller = new AbortController();
    void fetch("/api/referrals/mine", { cache: "no-store", signal: controller.signal }).then(async response => {
      const payload = await response.json().catch(() => null) as (Feed & { message?: string }) | null;
      if (controller.signal.aborted) return;
      if (!response.ok || !payload) { setError(payload?.message ?? "تعذّر تحميل عملك السريري."); return; }
      setFeed({ toMe: payload.toMe ?? [], sentOpen: payload.sentOpen ?? [], returnedToMe: payload.returnedToMe ?? [] });
      setError(null);
    }).catch(() => {
      if (!controller.signal.aborted) setError("تعذّر الاتصال بالخادم.");
    });
    return () => controller.abort();
  }, [canLoadClinicalWork]);

  const visibleFeed = canLoadClinicalWork ? feed : null;
  const visibleError = canLoadClinicalWork ? error : null;

  return (
    <main dir="rtl" className="mx-auto max-w-4xl p-4 pb-24">
      <PageHeader title="عملي السريري" subtitle="الإحالات إليك ومنك، وما عاد إليك، وجدول مواعيدك" />
      {unlinkedAdmin ? (
        <section
          data-testid="my-work-unlinked-notice"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm font-bold text-amber-900"
        >
          هذا الحساب غير مرتبط بملف طبيب نشط حاليًا؛ العرض السريري «عملي السريري» متاح فقط بعد ربط الحساب بملف طبيب نشط من صفحة المستخدمين والصلاحيات.
        </section>
      ) : (
        <>
          <DoctorDailyScheduleCard />
          {visibleError ? (
            <p role="alert" className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{visibleError}</p>
          ) : null}
          {!visibleFeed && !visibleError ? <p className="text-xs text-slate-400">جارٍ التحميل…</p> : null}
          {visibleFeed ? (
            <>
              <Section title="عادت إليك" empty="لا إحالات عادت إليك بانتظار اطّلاعك." count={visibleFeed.returnedToMe.length}>
                {visibleFeed.returnedToMe.map((row) => <ReferralLine key={row.id} row={row} side="from" />)}
              </Section>
              <Section title="أُحيلت إليك" empty="لا إحالات مفتوحة إليك." count={visibleFeed.toMe.length}>
                {visibleFeed.toMe.map((row) => <ReferralLine key={row.id} row={row} side="to" />)}
              </Section>
              <Section title="أحلتَها ولم تعد بعد" empty="لا إحالات مفتوحة منك." count={visibleFeed.sentOpen.length}>
                {visibleFeed.sentOpen.map((row) => <ReferralLine key={row.id} row={row} side="from" />)}
              </Section>
            </>
          ) : null}
        </>
      )}
    </main>
  );
}
