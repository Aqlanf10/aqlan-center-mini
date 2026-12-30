"use client";

import { useMemo, useState } from "react";
import type { ReceptionSummaryAccount, ReceptionSummaryAppointment, ReceptionSummaryCurrencyBalance, ReceptionSummaryLab, ReceptionSummaryOpenVisit } from "@/app/api/patients/[id]/reception-read";
import { CLINIC_BASE_CURRENCY, CURRENCY_LABEL, formatMoney, type Currency } from "@/lib/money";
import { getAppointmentTypeBadge, getAppointmentTypeLabel } from "@/lib/schedule";
import { LAB_STATUS_LABEL, type LabOrderStatus } from "@/lib/lab";
import { btnSecondary, btnPrimary, btnNavy, btnSuccess, panel } from "./styles";

const APPT_STATUS_LABEL: Record<string, { label: string; cls: string }> = {
  booked: { label: "محجوز", cls: "border-info-300 bg-info-50 text-info-900" },
  arrived: { label: "وصل العيادة", cls: "border-success-300 bg-success-50 text-success-900" },
  done: { label: "مكتمل", cls: "border-slate-200 bg-slate-100 text-slate-700" },
  cancelled: { label: "ملغى", cls: "border-danger-300 bg-danger-50 text-danger-900" },
  no_show: { label: "لم يحضر", cls: "border-warning-300 bg-warning-50 text-warning-900" },
};

const VISIT_STATUS_LABEL: Record<string, string> = {
  waiting: "في صالة الانتظار",
  called: "تم النداء للدخول",
  in_chair: "عند الطبيب على الكرسي",
  done: "انتهت الزيارة",
};

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("ar-YE-u-nu-latn", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

/* ─────────────────────────── بطاقات تبويب الملخص (Concept 1) ─────────────────────────── */

export function VisitJourneyTracker({
  openVisit,
  hasTodayAppointment,
  plannedVisitsCount,
  canCreateVisits,
  startingVisit,
  startVisitError,
  onStartVisit,
  onOpenTodayTab,
  onOpenAppointmentsTab,
}: {
  openVisit: ReceptionSummaryOpenVisit | null;
  hasTodayAppointment: boolean;
  plannedVisitsCount: number | undefined;
  canCreateVisits: boolean;
  startingVisit: boolean;
  startVisitError: string;
  onStartVisit: () => void;
  onOpenTodayTab: () => void;
  onOpenAppointmentsTab: () => void;
}) {
  const stepIndex = !openVisit
    ? hasTodayAppointment
      ? 1
      : 0
    : openVisit.status === "in_chair"
      ? 3
      : openVisit.status === "done"
        ? 4
        : 2;

  const steps = [
    { num: 1, label: "تم الحجز" },
    { num: 2, label: "وصلت" },
    { num: 3, label: "عند الطبيب" },
    { num: 4, label: "التحصيل والمغادرة" },
  ];

  return (
    <section className={panel} aria-label="زيارة اليوم وحالة الانتظار">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-sm font-black text-navy-900">🪑 زيارة اليوم وحالة الانتظار</h2>
          <p className="text-xs text-slate-500">تتبع مسار المريض اليوم من الوصول حتى التحصيل والمغادرة.</p>
        </div>
        {openVisit ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-success-300 bg-success-50 px-2.5 py-1 text-[11px] font-black text-success-900">
            <span className="h-2 w-2 rounded-full bg-success-500" />
            زيارة #{openVisit.id} · {VISIT_STATUS_LABEL[openVisit.status] ?? openVisit.status}
          </span>
        ) : (
          <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-600">
            لا توجد زيارة مفتوحة الآن
          </span>
        )}
      </div>

      {/* 4-step tracker */}
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="مراحل زيارة اليوم">
        {steps.map((step) => {
          const completed = stepIndex > step.num;
          const active = stepIndex === step.num;
          return (
            <li
              key={step.num}
              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-bold transition-colors ${
                active
                  ? "border-navy-800 bg-navy-800 text-white shadow-2xs"
                  : completed
                    ? "border-success-300 bg-success-50 text-success-900"
                    : "border-slate-200 bg-slate-50/70 text-slate-500"
              }`}
            >
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-black ${
                  active
                    ? "bg-accent-500 text-navy-950"
                    : completed
                      ? "bg-success-500 text-white"
                      : "bg-white text-slate-500 border border-slate-200"
                }`}
              >
                {completed ? "✓" : step.num}
              </span>
              <span className="text-[11px] leading-snug">{step.label}</span>
            </li>
          );
        })}
      </ol>

      {openVisit ? (
        <div className="grid grid-cols-2 gap-2 rounded-xl border border-navy-100 bg-navy-50/60 p-3 text-xs sm:grid-cols-4">
          <div>
            <p className="text-[11px] text-slate-500">الطبيب</p>
            <p className="font-bold text-navy-900">{openVisit.doctorName ?? "غير محدد"}</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">وقت الوصول</p>
            <p className="font-bold text-navy-900">{formatTimeShort(openVisit.arrivedAt) || "—"}</p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">وقت الموعد / الكرسي</p>
            <p className="font-bold text-navy-900">
              {openVisit.appointmentTime ? <bdi dir="ltr">{openVisit.appointmentTime}</bdi> : "دخول مباشر"}
              {openVisit.chair ? ` · كرسي ${openVisit.chair}` : ""}
            </p>
          </div>
          <div>
            <p className="text-[11px] text-slate-500">نوع الجلسة</p>
            <p className="font-bold text-navy-900">
              {getAppointmentTypeLabel(openVisit.appointmentType) ?? "زيارة عامة"}
            </p>
          </div>
        </div>
      ) : null}

      {startVisitError && (
        <p role="alert" className="rounded-xl border border-danger-300 bg-danger-50 px-3 py-2 text-xs font-bold text-danger-900">
          {startVisitError}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap items-center gap-2">
          {!openVisit && canCreateVisits && (
            <button type="button" className={btnPrimary} disabled={startingVisit} onClick={onStartVisit}>
              {startingVisit ? "جارٍ التسجيل…" : "بدء زيارة اليوم"}
            </button>
          )}
          <button type="button" className={btnNavy} onClick={onOpenTodayTab}>
            {openVisit ? "متابعة الزيارة / التحصيل" : "فتح تبويب زيارة اليوم"}
          </button>
        </div>
        {typeof plannedVisitsCount === "number" && plannedVisitsCount > 0 && (
          <button
            type="button"
            onClick={onOpenAppointmentsTab}
            className="rounded-lg border border-info-300 bg-info-50 px-2.5 py-1.5 text-xs font-bold text-info-900 hover:bg-info-100"
          >
            جلسات مخططة بانتظار الجدولة: {plannedVisitsCount}
          </button>
        )}
      </div>
    </section>
  );
}

export function UpcomingAppointmentsCard({
  appointments,
  totalCount,
  canCreateAppointments,
  onOpenTab,
  onBookNew,
}: {
  appointments: ReceptionSummaryAppointment[];
  totalCount: number;
  canCreateAppointments: boolean;
  onOpenTab: () => void;
  onBookNew: () => void;
}) {
  return (
    <section className={panel} aria-label="المواعيد القادمة">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-black text-navy-900">📅 المواعيد القادمة</h2>
          <span className="rounded-full bg-navy-50 px-2 py-0.5 text-[11px] font-extrabold text-navy-800">
            {totalCount}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={btnSecondary} onClick={onOpenTab}>
            فتح التبويب
          </button>
          {canCreateAppointments && (
            <button type="button" className={btnPrimary} onClick={onBookNew}>
              + حجز موعد جديد
            </button>
          )}
        </div>
      </div>

      {appointments.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-center text-xs font-semibold text-slate-500">
          لا توجد مواعيد قادمة محجوزة لهذا المريض.
        </p>
      ) : (
        <>
          <div className="space-y-2 sm:hidden">
            {appointments.map((appt) => {
              const statusMeta = APPT_STATUS_LABEL[appt.status] ?? {
                label: appt.status,
                cls: "border-slate-200 bg-slate-50 text-slate-700",
              };
              const typeLabel = getAppointmentTypeLabel(appt.appointmentType);
              return (
                <div key={appt.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-bold text-navy-900">
                      <bdi dir="ltr">{appt.date}</bdi> · <bdi dir="ltr">{appt.time}</bdi>
                      <span className="ms-1 text-[10px] font-normal text-slate-400">({appt.durationMinutes} د)</span>
                    </span>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                      {statusMeta.label}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-600">
                    <span>{appt.doctorName ?? "غير محدد"}</span>
                    {typeLabel ? (
                      <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${getAppointmentTypeBadge(appt.appointmentType)}`}>
                        {typeLabel}
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="hidden overflow-x-auto sm:block">
            <table className="w-full min-w-[460px] text-right text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                  <th className="py-2 font-bold">التاريخ والوقت</th>
                  <th className="py-2 font-bold">الطبيب</th>
                  <th className="py-2 font-bold">النوع</th>
                  <th className="py-2 font-bold">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {appointments.map((appt) => {
                  const statusMeta = APPT_STATUS_LABEL[appt.status] ?? {
                    label: appt.status,
                    cls: "border-slate-200 bg-slate-50 text-slate-700",
                  };
                  const typeLabel = getAppointmentTypeLabel(appt.appointmentType);
                  return (
                    <tr key={appt.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 font-bold text-navy-900">
                        <bdi dir="ltr">{appt.date}</bdi>{" "}
                        <span className="text-slate-500">·</span>{" "}
                        <bdi dir="ltr">{appt.time}</bdi>
                        <span className="ms-1 text-[10px] font-normal text-slate-400">({appt.durationMinutes} د)</span>
                      </td>
                      <td className="py-2.5 text-slate-700">{appt.doctorName ?? "غير محدد"}</td>
                      <td className="py-2.5">
                        {typeLabel ? (
                          <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${getAppointmentTypeBadge(appt.appointmentType)}`}>
                            {typeLabel}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>
                          {appt.patientConfirmedAt && (
                            <span className="rounded-full border border-success-300 bg-success-50 px-1.5 py-0.5 text-[10px] font-bold text-success-900">
                              مؤكّد ✓
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

export function AccountSummaryCard({
  patientId,
  account,
  canCollect,
  onCollect,
  onOpenAccountTab,
}: {
  patientId: number;
  account: ReceptionSummaryAccount;
  canCollect: boolean;
  onCollect: (currency?: Currency, suggestedMinor?: number | null) => void;
  onOpenAccountTab: () => void;
}) {
  const [showAllCurrencies, setShowAllCurrencies] = useState(false);

  const visibleBalances = useMemo(() => {
    if (showAllCurrencies) return account.balances;
    const active = account.balances.filter(
      (b) =>
        b.currency === CLINIC_BASE_CURRENCY ||
        b.dueMinor !== 0 ||
        b.paidMinor !== 0 ||
        (b.scheduledDueMinor ?? 0) !== 0 ||
        b.otherMinor !== 0,
    );
    return active.length > 0 ? active : account.balances.slice(0, 1);
  }, [account.balances, showAllCurrencies]);

  const hiddenCount = account.balances.length - visibleBalances.length;

  return (
    <section className={panel} aria-label="ملخص حساب المريض">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div>
          <h2 className="text-sm font-black text-navy-900">
            <span aria-hidden="true">💳 </span>حساب المريض
          </h2>
          <p className="text-[11px] text-slate-500">كل عملة مستقلة (YER / SAR / USD) — لا تُجمع العملات أبدًا.</p>
        </div>
        {account.openInvoicesCount > 0 && (
          <span className="rounded-full border border-warning-300 bg-warning-50 px-2.5 py-0.5 text-[11px] font-black text-warning-900">
            {account.openInvoicesCount} فاتورة مفتوحة
          </span>
        )}
      </div>

      <div className="space-y-2.5">
        {visibleBalances.map((row: ReceptionSummaryCurrencyBalance) => {
          const hasDue = row.dueMinor > 0;
          const isCredit = row.dueMinor < 0;
          return (
            <div
              key={row.currency}
              data-testid={`summary-balance-${row.currency}`}
              className={`rounded-xl border p-3 ${
                hasDue
                  ? "border-warning-300 bg-warning-50/70"
                  : isCredit
                    ? "border-success-300 bg-success-50/70"
                    : "border-slate-200 bg-slate-50/70"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-black text-navy-900">{CURRENCY_LABEL[row.currency]}</strong>
                <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-extrabold text-slate-600">
                  {row.currency}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">{isCredit ? "دائن" : "المتبقي"}</p>
                  <p
                    className={`text-xs font-black ${
                      hasDue ? "text-warning-900" : isCredit ? "text-success-900" : "text-navy-900"
                    }`}
                  >
                    {formatMoney(Math.abs(row.dueMinor), row.currency)}
                  </p>
                </div>
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">المدفوع</p>
                  <p className="text-xs font-bold text-navy-900">{formatMoney(row.paidMinor, row.currency)}</p>
                </div>
                <div className="rounded-lg bg-white/80 p-1.5">
                  <p className="text-[10px] text-slate-500">مستحق اليوم</p>
                  <p className="text-xs font-bold text-navy-900">
                    {row.scheduledDueMinor === null ? "مراجعة" : formatMoney(row.scheduledDueMinor, row.currency)}
                  </p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllCurrencies(true)}
          className="text-[11px] font-bold text-navy-700 hover:text-navy-900 hover:underline"
        >
          عرض جميع العملات ({account.balances.map((b) => b.currency).join(" / ")})
        </button>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canCollect && (
          <button type="button" className={btnSuccess} onClick={() => onCollect()}>
            تحصيل دفعة
          </button>
        )}
        <a
          href={`/print/statement/${patientId}`}
          target="_blank"
          rel="noopener"
          className={btnSecondary}
        >
          🖨️ كشف حساب
        </a>
        <button type="button" className={btnSecondary} onClick={onOpenAccountTab}>
          تفاصيل الحساب
        </button>
      </div>
    </section>
  );
}

export function LabAndDocumentsCard({
  labSummary,
  canViewLabOrders,
  canUploadXrays,
  onOpenLabTab,
  onOpenDocumentsTab,
}: {
  labSummary: ReceptionSummaryLab | undefined;
  canViewLabOrders: boolean;
  canUploadXrays: boolean;
  onOpenLabTab: () => void;
  onOpenDocumentsTab: () => void;
}) {
  if (!canViewLabOrders && !canUploadXrays) return null;
  const sectionTitle =
    canViewLabOrders && canUploadXrays
      ? "المعمل والمستندات"
      : canViewLabOrders
        ? "المعمل"
        : "المستندات";
  return (
    <section className={panel} aria-label={sectionTitle}>
      <h2 className="border-b border-slate-100 pb-2 text-sm font-black text-navy-900">
        {canViewLabOrders ? `🧪 ${sectionTitle}` : `📁 ${sectionTitle}`}
      </h2>

      {canViewLabOrders && labSummary && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-navy-900">طلبات المعمل:</span>
              <span className="rounded-full bg-navy-50 px-2 py-0.5 text-[11px] font-bold text-navy-800">
                مفتوحة {labSummary.openCount}
              </span>
              {labSummary.readyCount > 0 && (
                <span className="rounded-full border border-warning-300 bg-warning-100 px-2 py-0.5 text-[11px] font-black text-warning-900">
                  جاهز للاستلام {labSummary.readyCount}
                </span>
              )}
            </div>
            <button type="button" onClick={onOpenLabTab} className="font-bold text-brand-blue hover:underline">
              عرض الكل
            </button>
          </div>

          {labSummary.items.length === 0 ? (
            <p className="text-xs text-slate-500">لا توجد طلبات معمل مفتوحة حاليًا.</p>
          ) : (
            <ul className="space-y-1.5">
              {labSummary.items.map((item) => {
                const statusLabel = LAB_STATUS_LABEL[item.status as LabOrderStatus] ?? item.status;
                const isReady = item.status === "received";
                return (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-bold text-navy-900">{item.workType}</p>
                      <p className="text-[11px] text-slate-500">
                        {item.labName} · الموعد المتوقع <bdi dir="ltr">{item.dueDate}</bdi>
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                        isReady
                          ? "border border-warning-300 bg-warning-100 text-warning-900"
                          : "border border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      {statusLabel}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {canUploadXrays && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-canvas/60 p-3 text-xs ${
            canViewLabOrders ? "mt-2" : ""
          }`}
        >
          <div>
            <p className="font-bold text-navy-900">🗂️ المستندات والأشعة الخارجية</p>
            <p className="text-[11px] text-slate-500">رفع فقط للطبيب المعالج — المعاينة السريرية محجوبة.</p>
          </div>
          <button type="button" className={btnNavy} onClick={onOpenDocumentsTab}>
            رفع ملف
          </button>
        </div>
      )}
    </section>
  );
}
