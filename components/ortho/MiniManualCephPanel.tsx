"use client";

import React, { useMemo, useState } from "react";
import { ClipboardEdit, Save, Sparkles } from "lucide-react";
import type { AnalysisMetric, Language } from "./orthocore/types/ortho";
import { tr } from "./orthocore/i18n/translations";

type ManualCephDomain = "sagittal" | "vertical" | "dental_u" | "dental_l" | "soft";

interface ManualCephField {
  key: string;
  domain: ManualCephDomain;
  labelAr: string;
  labelEn: string;
  unit: "deg" | "mm";
  normRange: string;
  minNorm: number;
  maxNorm: number;
  scaleMin: number;
  scaleMax: number;
  highInterpAr: string;
  lowInterpAr: string;
  highInterpEn: string;
  lowInterpEn: string;
}

const MANUAL_CEPH_FIELDS: ManualCephField[] = [
  { key: "SNA", domain: "sagittal", labelAr: "زاوية SNA (وضع الفك العلوي)", labelEn: "SNA Angle", unit: "deg", normRange: "82° ± 2°", minNorm: 80, maxNorm: 84, scaleMin: 70, scaleMax: 94, highInterpAr: "تقدم فك علوي", lowInterpAr: "تراجع فك علوي", highInterpEn: "Maxillary prognathism", lowInterpEn: "Maxillary retrognathism" },
  { key: "SNB", domain: "sagittal", labelAr: "زاوية SNB (وضع الفك السفلي)", labelEn: "SNB Angle", unit: "deg", normRange: "80° ± 2°", minNorm: 78, maxNorm: 82, scaleMin: 68, scaleMax: 92, highInterpAr: "تقدم فك سفلي", lowInterpAr: "تراجع فك سفلي", highInterpEn: "Mandibular prognathism", lowInterpEn: "Mandibular retrognathism" },
  { key: "ANB", domain: "sagittal", labelAr: "زاوية ANB (العلاقة الهيكلية)", labelEn: "ANB Angle", unit: "deg", normRange: "2° ± 2°", minNorm: 0, maxNorm: 4, scaleMin: -6, scaleMax: 10, highInterpAr: "صنف هيكلي ثانٍ (Class II)", lowInterpAr: "صنف هيكلي ثالث (Class III)", highInterpEn: "Skeletal Class II", lowInterpEn: "Skeletal Class III" },
  { key: "WITS_MM", domain: "sagittal", labelAr: "تقييم ويتس (Wits AO-BO)", labelEn: "Wits Appraisal", unit: "mm", normRange: "0 ± 2 mm", minNorm: -2, maxNorm: 2, scaleMin: -8, scaleMax: 10, highInterpAr: "علاقة Class II", lowInterpAr: "علاقة Class III", highInterpEn: "Class II tendency", lowInterpEn: "Class III tendency" },
  { key: "FMA", domain: "vertical", labelAr: "زاوية FMA (فرانكفورت - الفك السفلي)", labelEn: "FMA Angle", unit: "deg", normRange: "25° ± 3°", minNorm: 22, maxNorm: 28, scaleMin: 12, scaleMax: 42, highInterpAr: "نمو عمودي زائد", lowInterpAr: "نمو أفقي", highInterpEn: "Hyperdivergent", lowInterpEn: "Hypodivergent" },
  { key: "SN_GOGN", domain: "vertical", labelAr: "زاوية SN-GoGn", labelEn: "SN-GoGn Angle", unit: "deg", normRange: "32° ± 4°", minNorm: 28, maxNorm: 36, scaleMin: 18, scaleMax: 48, highInterpAr: "زاوية فكية عالية", lowInterpAr: "زاوية فكية منخفضة", highInterpEn: "High mandibular plane", lowInterpEn: "Low mandibular plane" },
  { key: "U1_SN", domain: "dental_u", labelAr: "ميل القواطع العلوية U1-SN", labelEn: "U1 to SN", unit: "deg", normRange: "104° ± 4°", minNorm: 100, maxNorm: 108, scaleMin: 85, scaleMax: 125, highInterpAr: "بروز أمامي للعلوي", lowInterpAr: "انكفاء للعلوي", highInterpEn: "Proclined U1", lowInterpEn: "Retroclined U1" },
  { key: "U1_NA_DEG", domain: "dental_u", labelAr: "زاوية U1-NA", labelEn: "U1 to NA (deg)", unit: "deg", normRange: "22° ± 4°", minNorm: 18, maxNorm: 26, scaleMin: 6, scaleMax: 40, highInterpAr: "بروز محوري علوي", lowInterpAr: "انكفاء علوي", highInterpEn: "Proclined U1-NA", lowInterpEn: "Retroclined U1-NA" },
  { key: "U1_NA_MM", domain: "dental_u", labelAr: "بروز U1-NA (مم)", labelEn: "U1 to NA (mm)", unit: "mm", normRange: "4 mm ± 2", minNorm: 2, maxNorm: 6, scaleMin: -2, scaleMax: 12, highInterpAr: "تقدم بدني علوي", lowInterpAr: "تراجع بدني علوي", highInterpEn: "Protrusive U1", lowInterpEn: "Retrusive U1" },
  { key: "IMPA", domain: "dental_l", labelAr: "ميل القواطع السفلية IMPA", labelEn: "IMPA Angle", unit: "deg", normRange: "90° ± 5°", minNorm: 85, maxNorm: 95, scaleMin: 75, scaleMax: 112, highInterpAr: "بروز القواطع السفلية", lowInterpAr: "انكفاء السفلية", highInterpEn: "Proclined L1", lowInterpEn: "Retroclined L1" },
  { key: "L1_NB_DEG", domain: "dental_l", labelAr: "زاوية L1-NB", labelEn: "L1 to NB (deg)", unit: "deg", normRange: "25° ± 4°", minNorm: 21, maxNorm: 29, scaleMin: 10, scaleMax: 42, highInterpAr: "بروز سفلي", lowInterpAr: "انكفاء سفلي", highInterpEn: "Proclined L1-NB", lowInterpEn: "Retroclined L1-NB" },
  { key: "L1_NB_MM", domain: "dental_l", labelAr: "بروز L1-NB (مم)", labelEn: "L1 to NB (mm)", unit: "mm", normRange: "4 mm ± 2", minNorm: 2, maxNorm: 6, scaleMin: -2, scaleMax: 12, highInterpAr: "تقدم بدني سفلي", lowInterpAr: "تراجع بدني سفلي", highInterpEn: "Protrusive L1", lowInterpEn: "Retrusive L1" },
  { key: "INTERINCISAL", domain: "dental_l", labelAr: "الزاوية بين القواطع", labelEn: "Interincisal Angle", unit: "deg", normRange: "130° ± 5°", minNorm: 125, maxNorm: 135, scaleMin: 105, scaleMax: 155, highInterpAr: "انكفاء القواطع", lowInterpAr: "بروز ثنائي القواطع", highInterpEn: "Obtuse / Upright", lowInterpEn: "Bimaxillary proclination" },
  { key: "NASOLABIAL", domain: "soft", labelAr: "الزاوية الأنفية الشفوية", labelEn: "Nasolabial Angle", unit: "deg", normRange: "95° – 110°", minNorm: 95, maxNorm: 110, scaleMin: 70, scaleMax: 135, highInterpAr: "منفرجة", lowInterpAr: "حادة", highInterpEn: "Obtuse", lowInterpEn: "Acute" },
  { key: "LS_ELINE", domain: "soft", labelAr: "الشفة العليا لخط E", labelEn: "Upper Lip to E-Line", unit: "mm", normRange: "-4 mm ± 2", minNorm: -6, maxNorm: -2, scaleMin: -10, scaleMax: 6, highInterpAr: "بروز الشفة العليا", lowInterpAr: "تراجع الشفة العليا", highInterpEn: "Protrusive upper lip", lowInterpEn: "Retrusive upper lip" },
  { key: "LI_ELINE", domain: "soft", labelAr: "الشفة السفلى لخط E", labelEn: "Lower Lip to E-Line", unit: "mm", normRange: "-2 mm ± 2", minNorm: -4, maxNorm: 0, scaleMin: -8, scaleMax: 8, highInterpAr: "بروز الشفة السفلى", lowInterpAr: "تراجع الشفة السفلى", highInterpEn: "Protrusive lower lip", lowInterpEn: "Retrusive lower lip" },
];

const GROUPS: Array<{ id: ManualCephDomain; code: string; ar: string; en: string }> = [
  { id: "sagittal", code: "01", ar: "العلاقة الهيكلية السهمية (Sagittal Skeletal)", en: "01. Sagittal Skeletal Relationship" },
  { id: "vertical", code: "02", ar: "نمط النمو العمودي (Vertical Pattern)", en: "02. Vertical Growth Pattern" },
  { id: "dental_u", code: "03", ar: "القواطع العلوية (Maxillary Dentition)", en: "03. Maxillary Dentition" },
  { id: "dental_l", code: "04", ar: "القواطع السفلية والعلاقة بين القواطع", en: "04. Mandibular & Interincisal" },
  { id: "soft", code: "05", ar: "تحليل الأنسجة الرخوة والشفاه (Soft Tissue)", en: "05. Soft Tissue Profile" },
];

function parseNumeric(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace("٫", ".");
  if (!cleaned || !/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function MiniManualCephPanel({
  lang,
  canEdit,
  initialMetrics,
  onSaveSummary,
}: {
  lang: Language;
  canEdit: boolean;
  initialMetrics?: ReadonlyArray<{ key: string; value: number | null }>;
  onSaveSummary: (summaryBlock: string, structuredMetrics: AnalysisMetric[]) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const m of initialMetrics ?? []) {
      if (m.value !== null && Number.isFinite(m.value)) {
        map[m.key] = String(m.value);
      }
    }
    return map;
  });
  const [savedNotice, setSavedNotice] = useState("");

  const filledEntries = useMemo(() => {
    return MANUAL_CEPH_FIELDS.flatMap((field) => {
      const val = parseNumeric(values[field.key] ?? "");
      if (val === null) return [];
      const status = val < field.minNorm ? "low" : val > field.maxNorm ? "high" : "normal";
      const interp =
        status === "normal"
          ? tr(lang, "ضمن المعدل الطبيعي", "Within norm")
          : status === "high"
            ? lang === "ar"
              ? field.highInterpAr
              : field.highInterpEn
            : lang === "ar"
              ? field.lowInterpAr
              : field.lowInterpEn;
      return [{ field, val, status, interp }];
    });
  }, [values, lang]);

  function importFromTraced() {
    if (!initialMetrics || initialMetrics.length === 0) return;
    const next: Record<string, string> = { ...values };
    for (const m of initialMetrics) {
      if (m.value !== null && Number.isFinite(m.value)) {
        next[m.key] = String(m.value);
      }
    }
    setValues(next);
    setSavedNotice(tr(lang, "تم استيراد القيم من آخر رسم سيفالومتري محفوظ.", "Imported values from latest saved Ceph tracing."));
  }

  function saveToCaseFindings() {
    if (!canEdit || filledEntries.length === 0) return;
    const lines = filledEntries.map(
      ({ field, val, interp }) =>
        `- ${field.key} (${lang === "ar" ? field.labelAr : field.labelEn}): ${val}${field.unit === "deg" ? "°" : " mm"} [${interp}]`,
    );
    const structuredMetrics: AnalysisMetric[] = filledEntries.map(({ field, val, interp }) => ({
      key: field.key,
      labelAr: field.labelAr,
      labelEn: field.labelEn,
      value: val,
      unit: field.unit,
      normRange: field.normRange,
      interpretation: interp,
      formulaDesc: "Manual cephalometric entry",
      requiresCalibration: false,
    }));
    const block = `[${tr(lang, "قيم السيفالومتري اليدوية", "Manual Cephalometric Lab")}]\n${lines.join("\n")}`;
    onSaveSummary(block, structuredMetrics);
    setSavedNotice(tr(lang, "تم حفظ القيم السيفالومترية اليدوية في سجل التحليلات والتقارير والتشخيص.", "Saved manual cephalometric analysis to studies, reports & diagnosis."));
  }

  return (
    <section
      aria-label={tr(lang, "إدخال قيم السيفالومتري اليدوية", "Manual Cephalometric Values Lab")}
      className="rounded-2xl border border-slate-200 bg-white p-4 space-y-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-bold text-slate-900 inline-flex items-center gap-2">
            <ClipboardEdit className="size-4 text-teal-700" />
            <span>{tr(lang, "مختبر قيم السيفالومتري اليدوية (16 معيارًا)", "Manual Cephalometric Values Lab (16 Parameters)")}</span>
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            {tr(
              lang,
              "أدخل القيم السيفالومترية الجاهزة من تقرير أشعة خارجي أو استوردها من الرسم الرقمي لمقارنتها فورًا بالنطاق المرجعي الطبيعي.",
              "Enter external cephalometric values or import from the traced radiograph for immediate norm-band comparison.",
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {initialMetrics && initialMetrics.length > 0 && (
            <button
              type="button"
              onClick={importFromTraced}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 hover:bg-sky-100"
            >
              <Sparkles className="size-3.5" />
              <span>{tr(lang, "استيراد من آخر رسم سيفالو", "Import from Latest Trace")}</span>
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              disabled={filledEntries.length === 0}
              onClick={saveToCaseFindings}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-40"
            >
              <Save className="size-3.5" />
              <span>{tr(lang, "حفظ الملخص للتشخيص", "Save Summary to Diagnosis")}</span>
            </button>
          )}
        </div>
      </div>

      {savedNotice && (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
          {savedNotice}
        </p>
      )}

      <div className="space-y-4">
        {GROUPS.map((group) => {
          const groupFields = MANUAL_CEPH_FIELDS.filter((f) => f.domain === group.id);
          return (
            <div key={group.id} className="space-y-2">
              <h4 className="text-xs font-bold text-navy-900 border-b border-slate-200 pb-1">
                {group.code}. {lang === "ar" ? group.ar : group.en}
              </h4>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {groupFields.map((field) => {
                  const val = parseNumeric(values[field.key] ?? "");
                  const status = val === null ? null : val < field.minNorm ? "low" : val > field.maxNorm ? "high" : "normal";
                  const span = Math.max(1, field.scaleMax - field.scaleMin);
                  const bandLeft = Math.max(0, Math.min(100, ((field.minNorm - field.scaleMin) / span) * 100));
                  const bandWidth = Math.max(4, Math.min(100 - bandLeft, ((field.maxNorm - field.minNorm) / span) * 100));
                  const dotPos = val === null ? null : Math.max(2, Math.min(98, ((val - field.scaleMin) / span) * 100));
                  return (
                    <div key={field.key} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5">
                      <label className="block text-xs font-semibold text-slate-800">
                        <span className="flex items-center justify-between gap-1">
                          <span>{lang === "ar" ? field.labelAr : field.labelEn}</span>
                          <span className="font-mono text-[10px] text-slate-500" dir="ltr">{field.normRange}</span>
                        </span>
                        <div className="mt-1 flex items-center gap-1.5">
                          <input
                            type="text"
                            inputMode="decimal"
                            dir="ltr"
                            disabled={!canEdit}
                            placeholder={field.unit === "deg" ? "°" : "mm"}
                            value={values[field.key] ?? ""}
                            onChange={(e) => {
                              setSavedNotice("");
                              setValues((prev) => ({ ...prev, [field.key]: e.target.value }));
                            }}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                          />
                          <span className="text-[11px] font-mono text-slate-500">{field.unit === "deg" ? "°" : "mm"}</span>
                        </div>
                      </label>
                      {/* Visual Norm-Band Bar */}
                      <div className="relative h-2 rounded-full bg-slate-200 overflow-hidden" dir="ltr">
                        <div
                          className="absolute inset-y-0 bg-emerald-400/70"
                          style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
                        />
                        {dotPos !== null && (
                          <div
                            className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 size-2.5 rounded-full border border-white ${
                              status === "normal" ? "bg-emerald-700" : status === "high" ? "bg-rose-600" : "bg-amber-600"
                            }`}
                            style={{ left: `${dotPos}%` }}
                          />
                        )}
                      </div>
                      {status && (
                        <p
                          className={`text-[11px] font-semibold ${
                            status === "normal" ? "text-emerald-800" : status === "high" ? "text-rose-800" : "text-amber-800"
                          }`}
                        >
                          {status === "normal"
                            ? tr(lang, "طبيعي", "Normal")
                            : status === "high"
                              ? lang === "ar"
                                ? field.highInterpAr
                                : field.highInterpEn
                              : lang === "ar"
                                ? field.lowInterpAr
                                : field.lowInterpEn}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
