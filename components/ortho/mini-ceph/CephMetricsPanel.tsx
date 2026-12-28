"use client";

import { CEPH_NORM_BANDS } from "@/lib/orthocore/orthoMath";
import type { Calibration, CephCompiledResult } from "./types";

function NormMeter({ metricKey, value }: { metricKey: string; value: number }) {
  const band = CEPH_NORM_BANDS[metricKey];
  if (!band) return null;
  const span = Math.max(1, band.scaleMax - band.scaleMin);
  const normLeft = Math.max(0, Math.min(100, ((band.min - band.scaleMin) / span) * 100));
  const normWidth = Math.max(6, Math.min(100 - normLeft, ((band.max - band.min) / span) * 100));
  const pos = Math.max(2, Math.min(98, ((value - band.scaleMin) / span) * 100));
  const isNormal = value >= band.min && value <= band.max;
  return (
    <div className="relative mt-1 h-2 w-full rounded-full bg-slate-200 overflow-hidden" dir="ltr">
      <div
        className="absolute inset-y-0 bg-emerald-400/75"
        style={{ left: `${normLeft}%`, width: `${normWidth}%` }}
      />
      <div
        className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border border-white shadow ${
          isNormal ? "bg-emerald-600" : "bg-amber-600"
        }`}
        style={{ left: `${pos}%` }}
      />
    </div>
  );
}

type CephMetricsPanelProps = {
  calibration: Calibration | null;
  computed: CephCompiledResult;
  schoolRef: { titleAr: string; citation: string } | undefined;
};

export function CephMetricsPanel({ calibration, computed, schoolRef }: CephMetricsPanelProps) {
  return (
    <div className="max-h-[38rem] overflow-auto rounded-xl border border-slate-200 bg-slate-50/60 p-2.5 space-y-2">
      <div className="flex items-center justify-between border-b border-slate-200 pb-1.5">
        <h4 className="text-xs font-bold text-slate-900">القياسات والانحراف المعياري</h4>
        <span className="text-[10px] font-semibold text-slate-600">
          {calibration ? "معايرة فعّالة" : "بدون معايرة (الزوايا فقط)"}
        </span>
      </div>

      {!calibration && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900">
          القياسات الخطية (mm) مثل Wits وE-Line معطّلة حتى تتم معايرة مسطرة الصورة بنقطتين.
        </p>
      )}

      {computed.ok && (() => {
        const anb = computed.metrics.find((m) => m.key === "ANB")?.value ?? null;
        const snMp = computed.metrics.find((m) => m.key === "SN_MP")?.value ?? null;
        const fma = computed.metrics.find((m) => m.key === "FMA")?.value ?? null;
        if (anb === null && snMp === null && fma === null) return null;
        const skeletalClass =
          anb === null
            ? null
            : anb > 4
              ? { label: "الصنف الهيكلي الثاني (Class II)", tone: "bg-amber-50 border-amber-200 text-amber-900" }
              : anb < 0
                ? { label: "الصنف الهيكلي الثالث (Class III)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
                : { label: "الصنف الهيكلي الأول (Class I)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" };
        const growthPattern =
          snMp !== null
            ? snMp > 36
              ? { label: "نمو عمودي زائد (Hyperdivergent)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
              : snMp < 28
                ? { label: "نمو أفقي / عضة عميقة (Hypodivergent)", tone: "bg-sky-50 border-sky-200 text-sky-900" }
                : { label: "نمو عمودي متوازن (Normodivergent)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" }
            : fma !== null
              ? fma > 30
                ? { label: "نمو عمودي زائد (FMA مرتفع)", tone: "bg-rose-50 border-rose-200 text-rose-900" }
                : fma < 20
                  ? { label: "نمو أفقي (FMA منخفض)", tone: "bg-sky-50 border-sky-200 text-sky-900" }
                  : { label: "نمو عمودي متوازن (FMA طبيعي)", tone: "bg-emerald-50 border-emerald-200 text-emerald-900" }
              : null;
        return (
          <div className="space-y-1" data-testid="mini-ceph-clinical-summary">
            {skeletalClass && (
              <div className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${skeletalClass.tone}`}>
                {skeletalClass.label} <span className="font-mono" dir="ltr">(ANB {anb}°)</span>
              </div>
            )}
            {growthPattern && (
              <div className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${growthPattern.tone}`}>
                {growthPattern.label}
                {snMp !== null ? (
                  <span className="font-mono" dir="ltr"> (SN-MP {snMp}°)</span>
                ) : fma !== null ? (
                  <span className="font-mono" dir="ltr"> (FMA {fma}°)</span>
                ) : null}
              </div>
            )}
          </div>
        );
      })()}

      {computed.ok && !computed.metrics.some((m) => m.value !== null) && (
        <p className="text-xs text-slate-600">مسودة غير مكتملة. أكمل المعالم المطلوبة لإظهار القياسات.</p>
      )}
      {computed.ok ? (
        <dl className="space-y-1.5 text-xs">
          {computed.metrics
            .filter((metric) => metric.value !== null || metric.key === "WITS_MM")
            .map((metric) => (
              <div key={metric.key} className="rounded-lg border border-slate-200 bg-white p-2 space-y-0.5">
                <div className="flex items-center justify-between gap-1">
                  <dt className="font-semibold text-slate-800">{metric.labelAr}</dt>
                  <dd className="font-mono font-bold text-slate-950" dir="ltr">
                    {metric.value === null
                      ? `غير متاح — ${metric.interpretation || "يلزم معايرة"}`
                      : `${metric.value} ${metric.unit}`}
                  </dd>
                </div>
                {metric.key === "NASOLABIAL_PN" && metric.value !== null && (
                  <p className="text-xs text-slate-600">{metric.interpretation}</p>
                )}
                {metric.normRange && (
                  <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                    <span dir="ltr">Norm: {metric.normRange}</span>
                    {metric.interpretation && (
                      <span className="font-medium text-teal-800 truncate">{metric.interpretation}</span>
                    )}
                  </div>
                )}
                {metric.value !== null && <NormMeter metricKey={metric.key} value={metric.value} />}
              </div>
            ))}
        </dl>
      ) : (
        <p className="text-xs text-slate-600">
          ضع المعالم على الأشعة (أو استخدم «اقتراح مواضع هندسية أولية» ثم راجعها يدويًا) لإظهار القياسات السيفالومترية.
        </p>
      )}

      {schoolRef && (
        <div className="rounded-lg border border-slate-200 bg-white p-2 text-[10px] text-slate-500">
          <p className="font-semibold text-slate-700">{schoolRef.titleAr}</p>
          <p className="mt-0.5">{schoolRef.citation}</p>
        </div>
      )}
    </div>
  );
}
